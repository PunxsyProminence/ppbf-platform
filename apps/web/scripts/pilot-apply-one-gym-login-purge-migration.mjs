import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the one gym login purge migration (docs/current/GYM2_PLAN.md 1c)
// inside one transaction: four family guards let the retention purge take one
// login off its rows in one gym, and nothing else. The operator names the host
// and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-sparring-free-text-name-scrub-migration.mjs.
// It is applied in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const quote = (text) => `'${text.replace(/'/g, "''")}'`;

/** What each guard body holds: every refusal it had, and the one admission. */
export const GUARDS = {
  family_message_reads: [
    'FAMILY_MESSAGE_READ_IS_NOT_DELETED', 'FAMILY_MESSAGE_READ_NOT_OF_A_PARENT_MESSAGE', 'FAMILY_MESSAGE_READ_IS_NOT_CHANGED',
  ],
  family_thread_posts: [
    'FAMILY_THREAD_POST_IS_NOT_DELETED', 'FAMILY_THREAD_POST_NEEDS_AN_AUTHOR', 'FAMILY_THREAD_POST_GUARDIAN_OF_THIS_CHILD',
    'FAMILY_THREAD_POST_STAFF_OF_THIS_GYM', 'FAMILY_THREAD_POST_THREAD_NOT_FOUND', 'FAMILY_THREAD_POST_UNDER_AN_OPENING_POST',
    'FAMILY_THREAD_POST_GUARDIAN_OWN_THREAD_ONLY', 'FAMILY_THREAD_POST_IS_APPEND_ONLY',
  ],
  family_thread_reads: [
    'FAMILY_THREAD_READ_IS_NOT_DELETED', 'FAMILY_THREAD_READ_POST_NOT_FOUND',
    'FAMILY_THREAD_READ_GUARDIAN_READS_STAFF_IN_OWN_THREAD', 'FAMILY_THREAD_READ_GUARDIAN_OF_THIS_CHILD',
    'FAMILY_THREAD_READ_STAFF_READS_GUARDIAN_POSTS', 'FAMILY_THREAD_READER_OF_THIS_GYM', 'FAMILY_THREAD_READ_IS_NOT_CHANGED',
  ],
  family_goals: [
    'FAMILY_GOAL_IS_NOT_DELETED', 'FAMILY_GOAL_NAMES_ITS_AUTHOR', 'FAMILY_GOAL_WRITER_OF_THIS_GYM', 'FAMILY_GOAL_IS_BORN_UNEDITED',
    'FAMILY_GOAL_CASCADE_ONLY_DETACHES', 'FAMILY_GOAL_DOES_NOT_MOVE', 'FAMILY_GOAL_WRITER_IS_KEPT', 'FAMILY_GOAL_RETIREMENT_IS_FINAL',
    'FAMILY_GOAL_COMPLETION_TIME_IS_KEPT', 'FAMILY_GOAL_CHANGE_NAMES_ITS_EDITOR', 'FAMILY_GOAL_GUARDIAN_EDITS_OWN',
  ],
};
const ADMISSION = ['ONE_GYM_LOGIN_PURGE', 'pilot.one_gym_login_purge'];

const triggerFor = (table) =>
  `CREATE TRIGGER trg_${table}_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.${table} FOR EACH ROW EXECUTE FUNCTION pilot.${table}_guard()`;

// Readiness asserts the result, not the attempt: each table's trigger read back
// from the catalog, firing in ordinary sessions ('O') and equal in full; each
// guard's body naming its refusals and its one admission.
export const READINESS_QUERY = `
  select ${Object.entries(GUARDS).map(([table, refusals]) => `
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('pilot.${table}') and not t.tgisinternal and t.tgenabled = 'O'
         and t.tgname = 'trg_${table}_guard' and pg_get_triggerdef(t.oid) = ${quote(triggerFor(table))}
    ) as ${table}_trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(array[${[...refusals, ...ADMISSION].map(quote).join(', ')}]::text[]) as marker
      where p.oid = to_regprocedure('pilot.${table}_guard()')) as ${table}_guard_ready`).join(',')}
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`ONE_GYM_LOGIN_PURGE_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // No table is locked: only function bodies change. Two applies at once
    // still wait on each other, so the wait is bounded like every other's.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Postgres prints a trigger's definition relative to the search_path: with
    // one that holds pilot it would leave out `pilot.` and read as not ready.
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
    '../../../infra/azure/pilot_slice_postgres_one_gym_login_purge_migration.sql',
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
  console.log(`Applied one gym login purge migration: ${migrationPath}`);
  console.log('PILOT ONE GYM LOGIN PURGE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ONE GYM LOGIN PURGE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
