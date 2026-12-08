import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the frustration-responses migration (lane FRUST-1, PR FRUST-1a: a
// coach's entry on how an athlete responded to frustration, CAP-J-004 and
// CAP-G-010; OVERWATCH GO on #2505) inside one transaction. The operator names
// the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-training-attempt-partials-migration.mjs.
// Overwatch applies it; a lane never does. It must be applied before FRUST-1b's
// code deploys: the route reads this table.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.frustration_responses')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'entry_id:uuid:NO:',
  'athlete_id:text:NO:',
  'observed_on:date:NO:',
  'set_off_by:text:NO:',
  'response_word:text:NO:',
  'response_note:text:YES:',
  'back_to_work:text:YES:',
  'author_account_id:text:YES:',
  'author_role:text:NO:',
  'created_at:timestamp with time zone:NO:now()',
  'removed_at:timestamp with time zone:YES:',
  'removed_by_account_id:text:YES:',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint. The
 * text checks carry a real tab, newline and carriage return, as printed.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_frustration_responses_athlete_fk FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE',
  'pilot_frustration_responses_author_fk FOREIGN KEY (author_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_frustration_responses_author_role_check CHECK ((author_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))",
  "pilot_frustration_responses_back_to_work_check CHECK (((back_to_work IS NULL) OR ((length(btrim(back_to_work, ' \t\n\r'::text)) > 0) AND (length(back_to_work) <= 500))))",
  'pilot_frustration_responses_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_frustration_responses_pkey PRIMARY KEY (organization_id, entry_id)',
  'pilot_frustration_responses_removed_by_fk FOREIGN KEY (removed_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_frustration_responses_response_note_check CHECK (((response_note IS NULL) OR ((length(btrim(response_note, ' \t\n\r'::text)) > 0) AND (length(response_note) <= 500))))",
  "pilot_frustration_responses_set_off_by_check CHECK (((length(btrim(set_off_by, ' \t\n\r'::text)) > 0) AND (length(set_off_by) <= 500)))",
  "pilot_frustration_responses_word_check CHECK ((response_word = ANY (ARRAY['kept_working'::text, 'went_quiet'::text, 'showed_it'::text, 'rushed_or_forced'::text, 'stepped_away'::text, 'something_else'::text])))",
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE INDEX idx_frustration_responses_live_athlete ON pilot.frustration_responses USING btree (organization_id, athlete_id, observed_on DESC, created_at DESC) WHERE (removed_at IS NULL)',
  'CREATE UNIQUE INDEX pilot_frustration_responses_pkey ON pilot.frustration_responses USING btree (organization_id, entry_id)',
];

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER trg_frustration_responses_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.frustration_responses FOR EACH ROW EXECUTE FUNCTION pilot.frustration_responses_guard()';

/** The refusals the guard's body must name, so a stub function of the same name fails. */
export const GUARD_REFUSALS = [
  'FRUSTRATION_RESPONSE_IS_NOT_DELETED',
  'FRUSTRATION_RESPONSE_WRITER_OF_THIS_GYM',
  'FRUSTRATION_RESPONSE_NOT_IN_THE_FUTURE',
  'FRUSTRATION_RESPONSE_IS_BORN_LIVE',
  'FRUSTRATION_RESPONSE_NOT_ABOUT_ONESELF',
  'FRUSTRATION_RESPONSE_ATHLETE_IS_LIVE',
  'FRUSTRATION_RESPONSE_ONLY_THE_AUTHOR_REMOVES',
  'FRUSTRATION_RESPONSE_CASCADE_ONLY_DETACHES',
  'FRUSTRATION_RESPONSE_REMOVAL_IS_FINAL',
  'FRUSTRATION_RESPONSE_IS_FIXED',
];

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O').
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'frustration_responses')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'frustration_responses')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select bool_and(position(refusal in p.prosrc) > 0)
       from pg_proc p, unnest(${textArray(GUARD_REFUSALS)}) as refusal
      where p.oid = to_regprocedure('pilot.frustration_responses_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`FRUSTRATION_RESPONSES_NOT_READY:${missing.join(',')}`);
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
    '../../../infra/azure/pilot_slice_postgres_frustration_responses_migration.sql',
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
  console.log(`Applied frustration responses migration: ${migrationPath}`);
  console.log('PILOT FRUSTRATION RESPONSES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT FRUSTRATION RESPONSES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
