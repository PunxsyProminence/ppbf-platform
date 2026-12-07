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

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/**
 * Every column as the catalog prints it: name, type, nullable, default. A table
 * of this name created any other way (by hand, or by an earlier draft) differs
 * here and is refused, not reported as migrated (reviewer finding on #2480).
 */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'entry_id:text:NO:',
  'title:text:NO:',
  'body:text:NO:',
  'area:text:YES:',
  'active:boolean:NO:true',
  'created_by_account_id:text:NO:',
  'created_by_role:text:NO:',
  'created_at:timestamp with time zone:NO:now()',
  'updated_by_account_id:text:YES:',
  'updated_by_role:text:YES:',
  'updated_at:timestamp with time zone:YES:',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint.
 */
export const EXPECTED_CONSTRAINTS = [
  "coach_doctrine_entries_body_check CHECK (((body ~ '[^[:space:]]'::text) AND (length(body) <= 8000)))",
  'coach_doctrine_entries_created_by_fk FOREIGN KEY (created_by_account_id) REFERENCES pilot.accounts(account_id)',
  'coach_doctrine_entries_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'coach_doctrine_entries_pkey PRIMARY KEY (organization_id, entry_id)',
  'coach_doctrine_entries_retired_recorded_check CHECK ((active OR (updated_at IS NOT NULL)))',
  "coach_doctrine_entries_title_check CHECK (((title ~ '[^[:space:]]'::text) AND (length(title) <= 200)))",
  'coach_doctrine_entries_updated_by_fk FOREIGN KEY (updated_by_account_id) REFERENCES pilot.accounts(account_id)',
  'coach_doctrine_entries_updated_together_check CHECK ((((updated_by_account_id IS NULL) = (updated_at IS NULL)) AND ((updated_by_role IS NULL) = (updated_at IS NULL))))',
];

export const EXPECTED_INDEX =
  'CREATE INDEX idx_coach_doctrine_entries_active ON pilot.coach_doctrine_entries USING btree (organization_id, active)';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'coach_doctrine_entries')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    pg_get_indexdef(to_regclass('pilot.idx_coach_doctrine_entries_active')) = ${quote(EXPECTED_INDEX)} as index_ready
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
    // Read readiness with search_path pinned to pg_catalog, as
    // pilot-apply-athlete-placement-spine-migration.mjs does: under a search_path
    // holding pilot, pg_get_constraintdef prints a foreign key's target without
    // `pilot.`, and a correct table would read as not ready (Codex on #2480).
    // set local ends with the transaction.
    await client.query('set local search_path to pg_catalog');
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
