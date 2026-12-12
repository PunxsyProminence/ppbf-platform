import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the sparring free-text name scrub migration (lane PURGE-1 PR b; plan
// PR #2690, OVERWATCH GO 2026-12-12) inside one transaction: the segment and
// incident guards admit the retention purge's name scrub of their free text,
// and nothing else. The operator names the host and database they believe they
// are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch
// refuses before connecting. Shaped as
// pilot-apply-sparring-exposure-void-reason-scrub-migration.mjs. Overwatch
// applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** The marker both guard bodies carry; the purge reads the same one before it deletes anything. */
export const SCRUB_MARKER = 'SPARRING_FREE_TEXT_NAME_SCRUB';

export const EXPECTED_EXPOSURE_TRIGGER =
  'CREATE TRIGGER pilot_sparring_exposure_void_guard BEFORE INSERT OR UPDATE ON pilot.sparring_exposure FOR EACH ROW EXECUTE FUNCTION pilot.sparring_exposure_void_guard()';
export const EXPECTED_INCIDENT_TRIGGER =
  'CREATE TRIGGER trg_sparring_incidents_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.sparring_incidents FOR EACH ROW EXECUTE FUNCTION pilot.sparring_incidents_guard()';

/** What each guard body must hold: every refusal it had, and the one admission. */
export const EXPOSURE_GUARD_MARKERS = [
  'SPARRING_EXPOSURE_INSERT_VOIDED',
  'SPARRING_EXPOSURE_VOIDED',
  'SPARRING_EXPOSURE_VOID_ONLY',
  'pilot.name_scrub_pattern',
  SCRUB_MARKER,
];
export const INCIDENT_GUARD_MARKERS = [
  'SPARRING_INCIDENT_NOT_DELETABLE',
  'SPARRING_INCIDENT_INSERT_VOIDED',
  'SPARRING_INCIDENT_FIXED_FIELDS',
  'SPARRING_INCIDENT_VOIDED',
  'SPARRING_INCIDENT_VOID_ONLY',
  'SPARRING_INCIDENT_SET_ONCE',
  'SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1',
  'SPARRING_INCIDENT_DATE_IN_FUTURE',
  'SPARRING_INCIDENT_RETURN_BEFORE_DAY',
  'SPARRING_INCIDENT_DAY_1_MISSING',
  'SPARRING_INCIDENT_REPORT_BEFORE_DAY',
  'pilot.name_scrub_pattern',
  SCRUB_MARKER,
];

const triggerReady = (table, name, definition) => `exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass(${quote(table)}) and not t.tgisinternal and t.tgenabled = 'O'
         and t.tgname = ${quote(name)}
         and pg_get_triggerdef(t.oid) = ${quote(definition)}
    )`;
const guardReady = (fn, markers) => `(select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(markers)}) as marker
      where p.oid = to_regprocedure(${quote(fn)}))`;

// Readiness asserts the result, not the attempt: each trigger read back from
// the catalog on its own table, firing in ordinary sessions ('O') and equal in
// full; each guard's body naming its refusals and its one admission.
export const READINESS_QUERY = `
  select
    ${triggerReady('pilot.sparring_exposure', 'pilot_sparring_exposure_void_guard', EXPECTED_EXPOSURE_TRIGGER)} as exposure_trigger_ready,
    ${guardReady('pilot.sparring_exposure_void_guard()', EXPOSURE_GUARD_MARKERS)} as exposure_guard_ready,
    ${triggerReady('pilot.sparring_incidents', 'trg_sparring_incidents_guard', EXPECTED_INCIDENT_TRIGGER)} as incident_trigger_ready,
    ${guardReady('pilot.sparring_incidents_guard()', INCIDENT_GUARD_MARKERS)} as incident_guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`SPARRING_FREE_TEXT_NAME_SCRUB_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Replacing the two triggers takes a brief exclusive lock on each table.
    // Rather than queue every record behind a long transaction already holding
    // a lock there, give up and let the operator re-run in a quieter moment.
    // Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // The readiness read compares catalog text, which Postgres prints relative
    // to the search_path: with one that holds pilot, the trigger definitions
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
    '../../../infra/azure/pilot_slice_postgres_sparring_free_text_name_scrub_migration.sql',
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
  console.log(`Applied sparring free text name scrub migration: ${migrationPath}`);
  console.log('PILOT SPARRING FREE TEXT NAME SCRUB MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SPARRING FREE TEXT NAME SCRUB MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
