import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the training-attempt-partials migration (lane FAIL-1, PR FAIL-1a: a
// staff member's mark that an attempt was partly done, CAP-G-002; OVERWATCH GO
// on #2495) inside one transaction. The operator names the host and database
// they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-goal-links-migration.mjs. Overwatch applies it in a release; a
// lane never does. It must be applied before FAIL-1a's code deploys: the
// attempt read joins this table.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.training_attempt_partials')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'attempt_id:text:NO:',
  'held:text:NO:',
  'did_not_hold:text:NO:',
  'marked_by_account_id:text:NO:',
  'marked_at:timestamp with time zone:NO:now()',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint. The
 * two checks carry a real tab, newline and carriage return, as printed.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_training_attempt_partials_attempt_fk FOREIGN KEY (organization_id, attempt_id) REFERENCES pilot.training_attempts(organization_id, attempt_id) ON DELETE CASCADE',
  "pilot_training_attempt_partials_did_not_hold_check CHECK (((length(btrim(did_not_hold, ' \t\n\r'::text)) > 0) AND (length(did_not_hold) <= 500)))",
  "pilot_training_attempt_partials_held_check CHECK (((length(btrim(held, ' \t\n\r'::text)) > 0) AND (length(held) <= 500)))",
  'pilot_training_attempt_partials_marked_by_fk FOREIGN KEY (marked_by_account_id) REFERENCES pilot.accounts(account_id)',
  'pilot_training_attempt_partials_pkey PRIMARY KEY (organization_id, attempt_id)',
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE UNIQUE INDEX pilot_training_attempt_partials_pkey ON pilot.training_attempt_partials USING btree (organization_id, attempt_id)',
];

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER pilot_training_attempt_partials_freeze BEFORE UPDATE ON pilot.training_attempt_partials FOR EACH ROW EXECUTE FUNCTION pilot.training_attempt_partials_freeze()';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O'). The freeze function's body must name its refusal,
// so a stub function of the same name fails.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'training_attempt_partials')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'training_attempt_partials')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select position('TRAINING_ATTEMPT_PARTIAL_IMMUTABLE' in p.prosrc) > 0
       from pg_proc p
      where p.oid = to_regprocedure('pilot.training_attempt_partials_freeze()')) as freeze_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`TRAINING_ATTEMPT_PARTIALS_NOT_READY:${missing.join(',')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Read readiness with search_path pinned to pg_catalog, as main's
    // coach-doctrine-entries and goal-links runners do: under a search_path
    // holding pilot, the catalog prints the definitions above without
    // `pilot.`, and a correct table would read as not ready. set local ends
    // with the transaction.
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
    '../../../infra/azure/pilot_slice_postgres_training_attempt_partials_migration.sql',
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
  console.log(`Applied training attempt partials migration: ${migrationPath}`);
  console.log('PILOT TRAINING ATTEMPT PARTIALS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT TRAINING ATTEMPT PARTIALS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
