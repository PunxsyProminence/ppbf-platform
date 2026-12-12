import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the capture-session-joins migration (lane VIDSTATE-1 PR b, 11E-F3;
// plan PR #2676, OVERWATCH GO) inside one transaction. The operator names the
// host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-sparring-exposure-void-migration.mjs.
// Overwatch applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.recording_session_joins')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default or not. */
export const EXPECTED_COLUMNS = [
  'account_id:text:NO:',
  'joined_at:timestamp with time zone:NO:default',
  'organization_id:text:NO:',
  'recording_session_id:text:NO:',
];

/**
 * The primary key and both foreign keys, compared IN FULL against the text
 * Postgres stores. Only those kinds are read: newer Postgres also lists each
 * NOT NULL as a constraint, which the column list above already checks.
 */
export const EXPECTED_CONSTRAINTS = [
  'recording_session_joins_account_fk:FOREIGN KEY (account_id) REFERENCES pilot.accounts(account_id) ON DELETE CASCADE',
  'recording_session_joins_pkey:PRIMARY KEY (recording_session_id, account_id)',
  'recording_session_joins_session_fk:FOREIGN KEY (organization_id, recording_session_id) REFERENCES pilot.recording_sessions(organization_id, recording_session_id) ON DELETE CASCADE',
];

export const EXPECTED_INDEX =
  'CREATE INDEX idx_recording_session_joins_account ON pilot.recording_session_joins USING btree (organization_id, account_id, joined_at DESC)';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog on pilot.recording_session_joins, so a same-named object
// elsewhere does not pass, and a table left behind with another shape (an
// extra column, a foreign key that restricts and would block the purge) fails.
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
    (select array_agg(c.conname || ':' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.convalidated and c.contype in ('p', 'f'))
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    exists (
      select 1 from pg_index i
       where i.indrelid = ${TABLE} and i.indisvalid
         and pg_get_indexdef(i.indexrelid) = ${quote(EXPECTED_INDEX)}
    ) as index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`CAPTURE_SESSION_JOINS_NOT_READY: ${missing.join(', ')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The foreign keys take a brief lock on pilot.recording_sessions and
    // pilot.accounts, which every capture and sign-in reads. Rather than queue
    // behind a long transaction, give up and let the operator re-run in a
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
    '../../../infra/azure/pilot_slice_postgres_capture_session_joins_migration.sql',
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
  console.log(`Applied capture session joins migration: ${migrationPath}`);
  console.log('PILOT CAPTURE SESSION JOINS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT CAPTURE SESSION JOINS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
