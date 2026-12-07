import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the goal-links migration (lane GOAL-1, PR GOAL-1a: a coach's links
// between one athlete's overlapping goals, CAP-C-012, storage only; OVERWATCH
// GO on #2486) inside one transaction. The operator names the host and
// database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-coach-doctrine-entries-migration.mjs. Overwatch applies it in a
// release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.goal_links')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'member_id:uuid:NO:gen_random_uuid()',
  'link_id:uuid:NO:',
  'athlete_id:text:NO:',
  'athlete_goal_id:text:YES:',
  'family_goal_id:uuid:YES:',
  'is_lead:boolean:NO:false',
  'created_by_account_id:text:YES:',
  'created_by_role:text:NO:',
  'created_at:timestamp with time zone:NO:now()',
  'updated_by_account_id:text:YES:',
  'updated_at:timestamp with time zone:YES:',
  'unlinked_at:timestamp with time zone:YES:',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_goal_links_athlete_fk FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE',
  'pilot_goal_links_athlete_goal_fk FOREIGN KEY (organization_id, athlete_goal_id) REFERENCES pilot.goals(organization_id, goal_id) ON DELETE CASCADE',
  'pilot_goal_links_changed_at_check CHECK ((((updated_by_account_id IS NULL) OR (updated_at IS NOT NULL)) AND ((unlinked_at IS NULL) OR (updated_at IS NOT NULL))))',
  'pilot_goal_links_created_by_fk FOREIGN KEY (created_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_goal_links_created_by_role_check CHECK ((created_by_role = 'coach'::text))",
  'pilot_goal_links_family_goal_fk FOREIGN KEY (organization_id, family_goal_id) REFERENCES pilot.family_goals(organization_id, goal_id) ON DELETE CASCADE',
  'pilot_goal_links_one_goal_check CHECK ((num_nonnulls(athlete_goal_id, family_goal_id) = 1))',
  'pilot_goal_links_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_goal_links_pkey PRIMARY KEY (organization_id, member_id)',
  'pilot_goal_links_updated_by_fk FOREIGN KEY (updated_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE INDEX idx_goal_links_live_athlete ON pilot.goal_links USING btree (organization_id, athlete_id, link_id) WHERE (unlinked_at IS NULL)',
  'CREATE UNIQUE INDEX pilot_goal_links_pkey ON pilot.goal_links USING btree (organization_id, member_id)',
  'CREATE UNIQUE INDEX uq_goal_links_live_athlete_goal ON pilot.goal_links USING btree (organization_id, athlete_goal_id) WHERE ((unlinked_at IS NULL) AND (athlete_goal_id IS NOT NULL))',
  'CREATE UNIQUE INDEX uq_goal_links_live_family_goal ON pilot.goal_links USING btree (organization_id, family_goal_id) WHERE ((unlinked_at IS NULL) AND (family_goal_id IS NOT NULL))',
  'CREATE UNIQUE INDEX uq_goal_links_live_lead ON pilot.goal_links USING btree (organization_id, link_id) WHERE ((unlinked_at IS NULL) AND is_lead)',
];

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER trg_goal_links_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.goal_links FOR EACH ROW EXECUTE FUNCTION pilot.goal_links_guard()';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O'): one switched to replica-only or off fails. The guard's body is checked
// for the refusals it must name, so a stub function of the same name fails.
export const GUARD_MARKERS = [
  'GOAL_LINK_IS_NOT_DELETED',
  'GOAL_LINK_WRITER_OF_THIS_GYM',
  'GOAL_LINK_GOAL_OF_THIS_ATHLETE',
  'GOAL_LINK_ONE_LIVE_LINK',
  'GOAL_LINK_IS_BORN_LIVE',
  'GOAL_LINK_CASCADE_ONLY_DETACHES',
  'GOAL_LINK_UNLINK_IS_FINAL',
  'GOAL_LINK_IS_FIXED',
];

export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'goal_links')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'goal_links')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(GUARD_MARKERS)}) as marker
      where p.oid = to_regprocedure('pilot.goal_links_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`GOAL_LINKS_NOT_READY:${missing.join(',')}`);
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
    '../../../infra/azure/pilot_slice_postgres_goal_links_migration.sql',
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
  console.log(`Applied goal links migration: ${migrationPath}`);
  console.log('PILOT GOAL LINKS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT GOAL LINKS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
