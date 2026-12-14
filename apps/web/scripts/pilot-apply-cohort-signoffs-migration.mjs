import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the cohort sign-offs migration (lane COHORT-1 PR a, 25F-F2; plan PR
// #2627, OVERWATCH GO 2026-12-11) inside one transaction. The operator names
// the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-sparring-exposure-void-migration.mjs.
// Overwatch applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.cohort_signoffs')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'athlete_id:text:NO:',
  'cohort_id:text:NO:',
  'organization_id:text:NO:',
  'signed_off_at:timestamp with time zone:NO:default',
  'signed_off_by_account_id:text:NO:',
  'signed_off_by_role:text:NO:',
  'signoff_id:text:NO:',
  'withdrawn_at:timestamp with time zone:YES:',
  'withdrawn_by_account_id:text:YES:',
  'withdrawn_by_role:text:YES:',
];

/**
 * Every constraint on the table, each compared IN FULL against the text
 * Postgres stores, and no others. The athlete and gym keys must cascade (the
 * retention purge deletes athletes outright); the withdraw check must hold
 * all-or-nothing.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_cohort_signoffs_athlete_fk=FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE',
  'pilot_cohort_signoffs_cohort_fk=FOREIGN KEY (organization_id, cohort_id) REFERENCES pilot.cohort_definitions(organization_id, cohort_id)',
  'pilot_cohort_signoffs_org_fk=FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_cohort_signoffs_pkey=PRIMARY KEY (organization_id, signoff_id)',
  'pilot_cohort_signoffs_signer_fk=FOREIGN KEY (signed_off_by_account_id) REFERENCES pilot.accounts(account_id)',
  'pilot_cohort_signoffs_withdrawer_fk=FOREIGN KEY (withdrawn_by_account_id) REFERENCES pilot.accounts(account_id)',
  'pilot_cohort_signoffs_withdrawn_check=CHECK ((((withdrawn_by_account_id IS NULL) AND (withdrawn_by_role IS NULL) AND (withdrawn_at IS NULL)) OR ((withdrawn_by_account_id IS NOT NULL) AND (withdrawn_by_role IS NOT NULL) AND (withdrawn_at IS NOT NULL))))',
];

/** One standing sign-off per athlete per cohort. */
export const EXPECTED_INDEX =
  'CREATE UNIQUE INDEX pilot_cohort_signoffs_standing ON pilot.cohort_signoffs USING btree (organization_id, athlete_id, cohort_id) WHERE (withdrawn_at IS NULL)';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog on pilot.cohort_signoffs, so a same-named object elsewhere does
// not pass. The table's constraints are exactly EXPECTED_CONSTRAINTS: each one
// present, validated and equal in full, and no other.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':'
                      || case when a.attnotnull then 'NO' else 'YES' end || ':'
                      || case when a.atthasdef then 'default' else '' end
                      order by a.attname)
       from pg_attribute a
      where a.attrelid = ${TABLE} and a.attnum > 0 and not a.attisdropped)
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select bool_and(exists (
              select 1 from pg_constraint c
               where c.conrelid = ${TABLE} and c.convalidated
                 and c.conname || '=' || pg_get_constraintdef(c.oid) = expected))
       from unnest(${textArray(EXPECTED_CONSTRAINTS)}) as expected) as constraints_ready,
    (select array_agg(c.conname || '=' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      -- Keys and checks only: newer Postgres also lists each NOT NULL here
      -- (contype 'n'), and columns_ready already compares nullability.
      where c.conrelid = ${TABLE} and c.contype in ('p', 'f', 'c', 'u', 'x'))
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_exact,
    exists (
      select 1 from pg_index i
       where i.indrelid = ${TABLE} and i.indisvalid
         and pg_get_indexdef(i.indexrelid) = ${quote(EXPECTED_INDEX)}
    ) as standing_index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['readiness'];
    throw new Error(`COHORT_SIGNOFFS_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Creating a table that references pilot.athletes, pilot.accounts and
    // pilot.cohort_definitions takes a brief lock on each. Rather than queue
    // behind a long transaction already holding one, give up and let the
    // operator re-run in a quieter moment. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // The readiness read compares catalog text, which Postgres prints relative
    // to the search_path: with one that holds pilot, the definitions above
    // would print without `pilot.` and a correct table would read as not
    // ready. set local ends with the transaction.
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
    '../../../infra/azure/pilot_slice_postgres_cohort_signoffs_migration.sql',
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
  console.log(`Applied cohort sign-offs migration: ${migrationPath}`);
  console.log('PILOT COHORT SIGNOFFS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT COHORT SIGNOFFS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
