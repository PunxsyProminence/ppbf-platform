import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the independent-executions migration (lane SKILL-1, PR SKILL-1a: a
// coach's mark that an athlete first performed a gym drill on their own,
// CAP-F-013, storage only; OVERWATCH GO on #2491) inside one transaction. The
// operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-goal-links-migration.mjs. Overwatch
// applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.independent_executions')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'mark_id:uuid:NO:gen_random_uuid()',
  'athlete_id:text:NO:',
  'lineage_id:text:NO:',
  'drill_id:text:NO:',
  'performed_on:date:NO:',
  'evidence_kind:text:NO:',
  'session_id:text:YES:',
  'attempt_id:text:YES:',
  "note:text:NO:''::text",
  'marked_by_account_id:text:YES:',
  'marked_at:timestamp with time zone:NO:now()',
  'withdrawn_at:timestamp with time zone:YES:',
  'withdrawn_by_account_id:text:YES:',
  'withdrawn_reason:text:YES:',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_independent_executions_athlete_fk FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE',
  'pilot_independent_executions_attempt_fk FOREIGN KEY (organization_id, attempt_id) REFERENCES pilot.training_attempts(organization_id, attempt_id) ON DELETE CASCADE',
  'pilot_independent_executions_drill_fk FOREIGN KEY (organization_id, drill_id) REFERENCES pilot.drills(organization_id, drill_id)',
  "pilot_independent_executions_evidence_check CHECK ((((evidence_kind = 'session'::text) AND (session_id IS NOT NULL) AND (attempt_id IS NULL)) OR ((evidence_kind = 'attempt'::text) AND (attempt_id IS NOT NULL) AND (session_id IS NULL)) OR ((evidence_kind = 'note'::text) AND (session_id IS NULL) AND (attempt_id IS NULL) AND (btrim(note, ' \t\r\n'::text) <> ''::text))))",
  'pilot_independent_executions_marked_by_fk FOREIGN KEY (marked_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  'pilot_independent_executions_note_check CHECK ((char_length(note) <= 140))',
  'pilot_independent_executions_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_independent_executions_pkey PRIMARY KEY (organization_id, mark_id)',
  'pilot_independent_executions_session_fk FOREIGN KEY (organization_id, session_id) REFERENCES pilot.sessions(organization_id, session_id) ON DELETE CASCADE',
  'pilot_independent_executions_withdrawn_by_fk FOREIGN KEY (withdrawn_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_independent_executions_withdrawn_check CHECK ((((withdrawn_at IS NULL) AND (withdrawn_reason IS NULL) AND (withdrawn_by_account_id IS NULL)) OR ((withdrawn_at IS NOT NULL) AND (withdrawn_reason IS NOT NULL) AND (btrim(withdrawn_reason, ' \t\r\n'::text) <> ''::text) AND (char_length(withdrawn_reason) <= 140))))",
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE UNIQUE INDEX pilot_independent_executions_pkey ON pilot.independent_executions USING btree (organization_id, mark_id)',
  'CREATE UNIQUE INDEX uq_independent_executions_live ON pilot.independent_executions USING btree (organization_id, athlete_id, lineage_id) WHERE (withdrawn_at IS NULL)',
];

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER trg_independent_executions_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.independent_executions FOR EACH ROW EXECUTE FUNCTION pilot.independent_executions_guard()';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O'): one switched to replica-only or off fails. The guard's body is checked
// for the refusals it must name, so a stub function of the same name fails.
export const GUARD_MARKERS = [
  'INDEPENDENT_EXECUTION_IS_NOT_DELETED',
  'INDEPENDENT_EXECUTION_CASCADE_ONLY_DETACHES',
  'INDEPENDENT_EXECUTION_IS_BORN_LIVE',
  'INDEPENDENT_EXECUTION_DRILL_OF_THIS_GYM',
  'INDEPENDENT_EXECUTION_EVIDENCE_OF_THIS_ATHLETE',
  'INDEPENDENT_EXECUTION_NOT_IN_FUTURE',
  'INDEPENDENT_EXECUTION_WITHDRAWAL_IS_FINAL',
  'INDEPENDENT_EXECUTION_IS_FIXED',
  'INDEPENDENT_EXECUTION_WRITER_OF_THIS_GYM',
];

export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'independent_executions')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'independent_executions')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(GUARD_MARKERS)}) as marker
      where p.oid = to_regprocedure('pilot.independent_executions_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`INDEPENDENT_EXECUTIONS_NOT_READY:${missing.join(',')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Read readiness with search_path pinned to pg_catalog, as
    // pilot-apply-coach-doctrine-entries-migration.mjs does on main: under a
    // search_path holding pilot, the catalog prints the definitions above
    // without `pilot.`, and a correct table would read as not ready (OVERWATCH
    // merge check on #2486; DOC-1a's first staging apply). set local ends with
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
    '../../../infra/azure/pilot_slice_postgres_independent_executions_migration.sql',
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
  console.log(`Applied independent executions migration: ${migrationPath}`);
  console.log('PILOT INDEPENDENT EXECUTIONS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT INDEPENDENT EXECUTIONS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
