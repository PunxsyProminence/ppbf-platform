import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the sparring-exposure void-reason scrub migration (lane PURGE-1 PR a,
// R-B; plan PR #2668, OVERWATCH GO 2026-12-12) inside one transaction: the void
// guard admits the retention purge's name scrub of a voided segment's reason,
// and nothing else. The operator names the host and database they believe they
// are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch
// refuses before connecting. Shaped as
// pilot-apply-sparring-exposure-void-migration.mjs. Overwatch applies it in a
// release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.sparring_exposure')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER pilot_sparring_exposure_void_guard BEFORE INSERT OR UPDATE ON pilot.sparring_exposure FOR EACH ROW EXECUTE FUNCTION pilot.sparring_exposure_void_guard()';

/**
 * What the guard's body must hold: the three refusals it had, and the one
 * admission this migration adds (the purge's pattern setting and the exact
 * pain-note expression). The purge reads the same setting name
 * (pilot-cleanup-deleted-data.mjs, voidReasonScrubAdmitted) before it deletes
 * anything.
 */
export const GUARD_MARKERS = [
  'SPARRING_EXPOSURE_INSERT_VOIDED',
  'SPARRING_EXPOSURE_VOIDED',
  'SPARRING_EXPOSURE_VOID_ONLY',
  'pilot.name_scrub_pattern',
  "btrim(left(regexp_replace(old.void_reason, scrub_pattern, '[name]', 'gi'), 500), E' \\t\\r\\n')",
];

// Readiness asserts the result, not the attempt: the trigger read back from the
// catalog on pilot.sparring_exposure, firing in ordinary sessions ('O') and
// equal in full; the guard's body naming its refusals and its one admission.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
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
    throw new Error(`SPARRING_EXPOSURE_VOID_REASON_SCRUB_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Replacing the trigger takes a brief exclusive lock on the sparring
    // exposure table. Rather than queue every record behind a long transaction
    // already holding a lock there, give up and let the operator re-run in a
    // quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // The readiness read compares catalog text, which Postgres prints relative
    // to the search_path: with one that holds pilot, the trigger definition
    // would print without `pilot.` and read as not ready. set local ends with
    // the transaction.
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
    '../../../infra/azure/pilot_slice_postgres_sparring_exposure_void_reason_scrub_migration.sql',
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
  console.log(`Applied sparring exposure void reason scrub migration: ${migrationPath}`);
  console.log('PILOT SPARRING EXPOSURE VOID REASON SCRUB MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SPARRING EXPOSURE VOID REASON SCRUB MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
