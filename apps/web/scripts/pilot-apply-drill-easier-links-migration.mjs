import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the drill-easier-links migration (lane EASYLINK-1, PR EASYLINK-1a: a
// coach's or organization admin's record that one drill of the gym is an easier
// option for another, CAP-D-011, storage only; OVERWATCH GO on #2529) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-goal-links-migration.mjs. Overwatch
// applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.drill_easier_links')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'link_id:uuid:NO:gen_random_uuid()',
  'drill_id:text:NO:',
  'easier_drill_id:text:NO:',
  'drill_lineage_id:text:NO:',
  'easier_lineage_id:text:NO:',
  'note:text:YES:',
  'created_by_account_id:text:YES:',
  'created_by_role:text:NO:',
  'created_at:timestamp with time zone:NO:now()',
  'removed_by_account_id:text:YES:',
  'removed_by_role:text:YES:',
  'removed_at:timestamp with time zone:YES:',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint. The
 * two drill keys carry no ON DELETE clause: NO ACTION, so a version a link
 * names is not deleted, and pilot-duplicate-reference-drills.mjs reads them as
 * readers.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_drill_easier_links_created_by_fk FOREIGN KEY (created_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_drill_easier_links_created_by_role_check CHECK ((created_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))",
  'pilot_drill_easier_links_drill_fk FOREIGN KEY (organization_id, drill_id) REFERENCES pilot.drill_library(organization_id, drill_id)',
  'pilot_drill_easier_links_easier_drill_fk FOREIGN KEY (organization_id, easier_drill_id) REFERENCES pilot.drill_library(organization_id, drill_id)',
  "pilot_drill_easier_links_note_check CHECK (((note IS NULL) OR ((note ~ '[^[:space:]]'::text) AND (length(note) <= 300))))",
  'pilot_drill_easier_links_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_drill_easier_links_pkey PRIMARY KEY (organization_id, link_id)',
  'pilot_drill_easier_links_removed_by_fk FOREIGN KEY (removed_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_drill_easier_links_removed_by_role_check CHECK ((removed_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))",
  'pilot_drill_easier_links_removed_together_check CHECK ((((removed_at IS NULL) = (removed_by_role IS NULL)) AND ((removed_by_account_id IS NULL) OR (removed_at IS NOT NULL))))',
  'pilot_drill_easier_links_two_drills_check CHECK ((drill_lineage_id <> easier_lineage_id))',
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE INDEX idx_drill_easier_links_drill ON pilot.drill_easier_links USING btree (organization_id, drill_id)',
  'CREATE INDEX idx_drill_easier_links_easier_drill ON pilot.drill_easier_links USING btree (organization_id, easier_drill_id)',
  'CREATE UNIQUE INDEX pilot_drill_easier_links_pkey ON pilot.drill_easier_links USING btree (organization_id, link_id)',
  'CREATE UNIQUE INDEX uq_drill_easier_links_live_pair ON pilot.drill_easier_links USING btree (organization_id, drill_lineage_id, easier_lineage_id) WHERE (removed_at IS NULL)',
];

/** INSERT and UPDATE only: a DELETE trigger would make pilot-duplicate-reference-drills.mjs refuse every run. */
export const EXPECTED_TRIGGER =
  'CREATE TRIGGER trg_drill_easier_links_guard BEFORE INSERT OR UPDATE ON pilot.drill_easier_links FOR EACH ROW EXECUTE FUNCTION pilot.drill_easier_links_guard()';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O'). The guard's body is checked for the refusals it must
// name, so a stub function of the same name fails.
export const GUARD_MARKERS = [
  'DRILL_EASIER_LINK_WRITER_OF_THIS_GYM',
  'DRILL_EASIER_LINK_DRILL_OF_THIS_GYM',
  'DRILL_EASIER_LINK_CURRENT_VERSION',
  'DRILL_EASIER_LINK_IS_BORN_LIVE',
  'DRILL_EASIER_LINK_CASCADE_ONLY_DETACHES',
  'DRILL_EASIER_LINK_REMOVAL_IS_FINAL',
  'DRILL_EASIER_LINK_IS_FIXED',
];

export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'drill_easier_links')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'drill_easier_links')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(GUARD_MARKERS)}) as marker
      where p.oid = to_regprocedure('pilot.drill_easier_links_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`DRILL_EASIER_LINKS_NOT_READY:${missing.join(',')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Read readiness with search_path pinned to pg_catalog, as the
    // coach-doctrine-entries and goal-links runners do on main: under a
    // search_path holding pilot, the catalog prints the definitions above
    // without `pilot.`, and a correct table would read as not ready. set local
    // ends with the transaction.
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
    '../../../infra/azure/pilot_slice_postgres_drill_easier_links_migration.sql',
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
  console.log(`Applied drill easier links migration: ${migrationPath}`);
  console.log('PILOT DRILL EASIER LINKS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT DRILL EASIER LINKS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
