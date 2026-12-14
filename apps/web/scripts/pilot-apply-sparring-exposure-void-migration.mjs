import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the sparring-exposure void migration (lane SPAR-3 PR a, 22F-F5; plan
// PR #2587, OVERWATCH GO Q1 A) inside one transaction. The operator names the
// host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-sparring-exposure-request-key-migration.mjs.
// Overwatch applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.sparring_exposure')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** The four void columns as the catalog prints them: name, type, nullable, no default. */
export const EXPECTED_COLUMNS = [
  'void_reason:text:YES:',
  'voided_at:timestamp with time zone:YES:',
  'voided_by_account_id:text:YES:',
  'voided_by_role:text:YES:',
];

/** The check, compared IN FULL against the text Postgres stores for this migration's own check. */
export const EXPECTED_CHECK =
  "CHECK ((((voided_at IS NULL) AND (voided_by_account_id IS NULL) AND (voided_by_role IS NULL) AND (void_reason IS NULL)) OR ((voided_at IS NOT NULL) AND (voided_by_account_id IS NOT NULL) AND COALESCE((voided_by_role = ANY (ARRAY['organization_admin'::text, 'admin'::text])), false) AND (void_reason IS NOT NULL) AND ((length(btrim(void_reason)) >= 1) AND (length(btrim(void_reason)) <= 500)))))";

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER pilot_sparring_exposure_void_guard BEFORE INSERT OR UPDATE ON pilot.sparring_exposure FOR EACH ROW EXECUTE FUNCTION pilot.sparring_exposure_void_guard()';

/** The refusals the guard must name, so a stub function of the same name fails. */
export const GUARD_MARKERS = [
  'SPARRING_EXPOSURE_INSERT_VOIDED',
  'SPARRING_EXPOSURE_VOIDED',
  'SPARRING_EXPOSURE_VOID_ONLY',
];

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog on pilot.sparring_exposure, so a same-named object elsewhere does
// not pass. The columns nullable with no default (a default would void every
// new segment, and the guard would refuse it); the check validated and equal in
// full; the trigger firing in ordinary sessions ('O') and equal in full; the
// guard's body naming its refusals.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':'
                      || case when a.attnotnull then 'NO' else 'YES' end || ':'
                      || case when a.atthasdef then 'default' else '' end
                      order by a.attname)
       from pg_attribute a
      where a.attrelid = ${TABLE} and not a.attisdropped
        and a.attname in ('voided_at', 'voided_by_account_id', 'voided_by_role', 'void_reason'))
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${TABLE}
         and c.conname = 'pilot_sparring_exposure_void_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = ${quote(EXPECTED_CHECK)}
    ) as check_ready,
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O'
         and t.tgname = 'pilot_sparring_exposure_void_guard'
         and pg_get_triggerdef(t.oid) = ${quote(EXPECTED_TRIGGER)}
    ) as trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(GUARD_MARKERS)}) as marker
      where p.oid = to_regprocedure('pilot.sparring_exposure_void_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`SPARRING_EXPOSURE_VOID_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The columns and the check take a brief exclusive lock on the sparring exposure table, which
    // every segment record and the contact caps read. Rather than queue every record and read behind
    // a long transaction already holding a lock there, give up and let the operator re-run in a
    // quieter moment. Nothing is half-applied: it is one transaction.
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
    '../../../infra/azure/pilot_slice_postgres_sparring_exposure_void_migration.sql',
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
  console.log(`Applied sparring exposure void migration: ${migrationPath}`);
  console.log('PILOT SPARRING EXPOSURE VOID MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SPARRING EXPOSURE VOID MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
