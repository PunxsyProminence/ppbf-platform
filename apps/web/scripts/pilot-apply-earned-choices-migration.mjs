import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the earned-choices migration (lane FLOORCARD, FC-2a: the athlete's
// display choices on their earned page) inside one transaction. The operator
// names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-plan-start-id-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

/**
 * Each primary key and CHECK as PostgreSQL prints it once this migration has
 * run (pg_get_constraintdef). None names a table, so the session's search_path
 * cannot change how it prints.
 */
export const CONSTRAINT_DEFINITIONS = {
  choices_pkey_ready: [
    'pilot.athlete_earned_choices', 'pilot_athlete_earned_choices_pkey',
    'PRIMARY KEY (organization_id, athlete_id)',
  ],
  finish_check_ready: [
    'pilot.athlete_earned_choices', 'pilot_athlete_earned_choices_finish_check',
    "CHECK ((finish = ANY (ARRAY['plank'::text, 'canvas'::text, 'hide'::text, 'brass'::text])))",
  ],
  pinned_goal_check_ready: [
    'pilot.athlete_earned_choices', 'pilot_athlete_earned_choices_pinned_goal_check',
    'CHECK (((pinned_goal_id IS NULL) OR ((char_length(pinned_goal_id) >= 1) AND (char_length(pinned_goal_id) <= 200))))',
  ],
  item_display_pkey_ready: [
    'pilot.athlete_earned_item_display', 'pilot_athlete_earned_item_display_pkey',
    'PRIMARY KEY (organization_id, athlete_id, item_kind, item_key)',
  ],
  item_kind_check_ready: [
    'pilot.athlete_earned_item_display', 'pilot_athlete_earned_item_display_kind_check',
    "CHECK ((item_kind = ANY (ARRAY['session_seal'::text, 'milestone'::text, 'recognition'::text, 'goal'::text, 'one_percent_club'::text])))",
  ],
  item_key_check_ready: [
    'pilot.athlete_earned_item_display', 'pilot_athlete_earned_item_display_key_check',
    "CHECK ((((char_length(item_key) >= 1) AND (char_length(item_key) <= 200)) AND ((item_kind <> 'session_seal'::text) OR (item_key ~ '^[1-9][0-9]*$'::text))))",
  ],
};

/** Each table's columns, in order: nothing more (no points, score, rank or count). */
export const TABLE_COLUMNS = {
  choices_columns_ready: [
    'pilot.athlete_earned_choices',
    ['organization_id', 'athlete_id', 'finish', 'pinned_goal_id', 'updated_at'],
  ],
  item_display_columns_ready: [
    'pilot.athlete_earned_item_display',
    ['organization_id', 'athlete_id', 'item_kind', 'item_key', 'on_display', 'updated_at'],
  ],
};

const quote = (text) => `'${text.replace(/'/g, "''")}'`;

function cascadingForeignKey(name, table) {
  return `exists (
      select 1 from pg_constraint
       where conname = ${quote(name)}
         and conrelid = to_regclass(${quote(table)})
         and contype = 'f' and confdeltype = 'c'
         and confrelid = to_regclass('pilot.athletes')
    )`;
}

// Readiness asserts the result, not the attempt, and names only what THIS
// migration adds, so it refuses a database the migration never reached, and a
// same-named table that only looks right:
//   * each table's foreign key cascades from pilot.athletes (a look-alike
//     without it would keep a purged athlete's choices);
//   * each primary key and CHECK, read back in full: one row per athlete, one
//     per item of a kind, the closed finish and kind lists, the key rules;
//   * each table's exact columns.
// The precedent compares its index's full definition
// (pilot-apply-athlete-plan-start-id-migration.mjs).
const READINESS_KEYS = [
  'choices_ready',
  'item_display_ready',
  ...Object.keys(CONSTRAINT_DEFINITIONS),
  ...Object.keys(TABLE_COLUMNS),
];

const READINESS_QUERY = `
  select
    ${cascadingForeignKey('pilot_athlete_earned_choices_athlete_fk', 'pilot.athlete_earned_choices')} as choices_ready,
    ${cascadingForeignKey('pilot_athlete_earned_item_display_athlete_fk', 'pilot.athlete_earned_item_display')} as item_display_ready,
${Object.entries(CONSTRAINT_DEFINITIONS).map(([ready, [table, name, definition]]) => `    exists (
      select 1 from pg_constraint
       where conname = ${quote(name)}
         and conrelid = to_regclass(${quote(table)})
         and pg_get_constraintdef(oid) = ${quote(definition)}
    ) as ${ready},`).join('\n')}
${Object.entries(TABLE_COLUMNS).map(([ready, [table, columns]]) => `    coalesce((
      select array_agg(attname::text order by attnum) from pg_attribute
       where attrelid = to_regclass(${quote(table)}) and attnum > 0 and not attisdropped
    ) = array[${columns.map(quote).join(', ')}]::text[], false) as ${ready}`).join(',\n')}
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply creates two new tables. Their foreign keys take a SHARE
    // ROW EXCLUSIVE lock on pilot.athletes. Rather than queue behind a long
    // transaction already holding a lock there, with the athletes table's
    // traffic queued behind this one, give up after 10 seconds and let the
    // operator re-run in a quieter moment (LOCKTO-FIX, #2377). Nothing is
    // half-applied: it is one transaction. A re-run (every release re-runs the
    // `all` list) changes nothing and takes no table lock
    // (earnedChoicesMigration.pg.test.ts reads pg_locks to show it).
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    // Every named part must come back true; a part the read did not return
    // counts as missing.
    const missing = row ? READINESS_KEYS.filter((key) => row[key] !== true) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`EARNED_CHOICES_NOT_READY: ${missing.join(', ')}`);
    }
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
    '../../../infra/azure/pilot_slice_postgres_earned_choices_migration.sql',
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
  console.log(`Applied earned choices migration: ${migrationPath}`);
  console.log('PILOT EARNED CHOICES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT EARNED CHOICES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
