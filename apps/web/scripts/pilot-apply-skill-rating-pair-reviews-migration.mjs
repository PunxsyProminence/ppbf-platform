import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the skill-rating-pair-reviews migration (lane SKREG-2, PR SKREG-2a:
// a staff member's dated mark that they reviewed one "lower than an earlier
// rating" pair, CAP-F-009, storage only; OVERWATCH GO on #2506) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-session-objective-outcomes-migration.mjs.
// Overwatch applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.skill_rating_pair_reviews')`;

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (items) => `array[${items.map(quote).join(', ')}]::text[]`;

/** Every column as the catalog prints it: name, type, nullable, default. */
export const EXPECTED_COLUMNS = [
  'organization_id:text:NO:',
  'review_id:uuid:NO:gen_random_uuid()',
  'athlete_id:text:NO:',
  'earlier_assessment_id:uuid:NO:',
  'newer_assessment_id:uuid:NO:',
  "note:text:NO:''::text",
  'reviewed_by_account_id:text:YES:',
  'reviewed_by_role:text:NO:',
  'reviewed_at:timestamp with time zone:NO:now()',
];

/**
 * Every key, foreign key and check, by name and definition as
 * pg_get_constraintdef prints them, and nothing else. NOT NULL is read from the
 * columns above, because only newer servers also list it as a constraint.
 */
export const EXPECTED_CONSTRAINTS = [
  'pilot_skill_rating_pair_reviews_athlete_fk FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE',
  'pilot_skill_rating_pair_reviews_earlier_fk FOREIGN KEY (organization_id, earlier_assessment_id) REFERENCES pilot.assessments(organization_id, assessment_id) ON DELETE CASCADE',
  'pilot_skill_rating_pair_reviews_newer_fk FOREIGN KEY (organization_id, newer_assessment_id) REFERENCES pilot.assessments(organization_id, assessment_id) ON DELETE CASCADE',
  'pilot_skill_rating_pair_reviews_note_check CHECK ((char_length(note) <= 500))',
  'pilot_skill_rating_pair_reviews_org_fk FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
  'pilot_skill_rating_pair_reviews_pkey PRIMARY KEY (organization_id, review_id)',
  'pilot_skill_rating_pair_reviews_reviewed_by_fk FOREIGN KEY (reviewed_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL',
  "pilot_skill_rating_pair_reviews_role_check CHECK ((reviewed_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))",
  'pilot_skill_rating_pair_reviews_two_ratings_check CHECK ((earlier_assessment_id <> newer_assessment_id))',
];

/** Every index on the table, the primary key's included, as pg_indexes prints it. */
export const EXPECTED_INDEXES = [
  'CREATE INDEX idx_skill_rating_pair_reviews_by_earlier ON pilot.skill_rating_pair_reviews USING btree (organization_id, earlier_assessment_id)',
  'CREATE INDEX idx_skill_rating_pair_reviews_by_newer ON pilot.skill_rating_pair_reviews USING btree (organization_id, newer_assessment_id)',
  'CREATE INDEX idx_skill_rating_pair_reviews_by_pair ON pilot.skill_rating_pair_reviews USING btree (organization_id, athlete_id, newer_assessment_id, earlier_assessment_id, reviewed_at DESC)',
  'CREATE UNIQUE INDEX pilot_skill_rating_pair_reviews_pkey ON pilot.skill_rating_pair_reviews USING btree (organization_id, review_id)',
];

export const EXPECTED_TRIGGER =
  'CREATE TRIGGER trg_skill_rating_pair_reviews_guard BEFORE INSERT OR DELETE OR UPDATE ON pilot.skill_rating_pair_reviews FOR EACH ROW EXECUTE FUNCTION pilot.skill_rating_pair_reviews_guard()';

// Readiness asserts the result, not the attempt: each piece is read back from
// the catalog and compared whole, so a missing, loosened or retyped piece reads
// false (or null) and the transaction rolls back. The trigger must fire in
// ordinary sessions ('O'): one switched to replica-only or off fails. The
// guard's body is checked for the refusals it must name, so a stub function of
// the same name fails.
export const GUARD_MARKERS = [
  'SKILL_RATING_REVIEW_IS_NOT_DELETED',
  'SKILL_RATING_REVIEW_IS_FIXED',
  'SKILL_RATING_REVIEW_PAIR_OF_THIS_ATHLETE',
  'SKILL_RATING_REVIEW_WRITER_OF_THIS_GYM',
];

export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    (select array_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '')
                      order by ordinal_position)
       from information_schema.columns
      where table_schema = 'pilot' and table_name = 'skill_rating_pair_reviews')
      = ${textArray(EXPECTED_COLUMNS)} as columns_ready,
    (select array_agg(c.conname || ' ' || pg_get_constraintdef(c.oid) order by c.conname)
       from pg_constraint c
      where c.conrelid = ${TABLE} and c.contype <> 'n')
      = ${textArray(EXPECTED_CONSTRAINTS)} as constraints_ready,
    (select bool_and(c.convalidated) from pg_constraint c where c.conrelid = ${TABLE} and c.contype in ('c', 'f'))
      as constraints_validated,
    (select array_agg(indexdef order by indexname) from pg_indexes
      where schemaname = 'pilot' and tablename = 'skill_rating_pair_reviews')
      = ${textArray(EXPECTED_INDEXES)} as indexes_ready,
    (select array_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
      where t.tgrelid = ${TABLE} and not t.tgisinternal and t.tgenabled = 'O')
      = ${textArray([EXPECTED_TRIGGER])} as trigger_ready,
    (select bool_and(position(marker in p.prosrc) > 0)
       from pg_proc p
       cross join unnest(${textArray(GUARD_MARKERS)}) as marker
      where p.oid = to_regprocedure('pilot.skill_rating_pair_reviews_guard()')) as guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`SKILL_RATING_PAIR_REVIEWS_NOT_READY:${missing.join(',')}`);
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
    '../../../infra/azure/pilot_slice_postgres_skill_rating_pair_reviews_migration.sql',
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
  console.log(`Applied skill rating pair reviews migration: ${migrationPath}`);
  console.log('PILOT SKILL RATING PAIR REVIEWS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SKILL RATING PAIR REVIEWS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
