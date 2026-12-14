import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the workout-template-not-set migration (lane NOTSET, design-fix item P8) inside one
// transaction: a workout template's difficulty and length may be "not set" (NULL). The operator
// names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, each piece looked up ON pilot.workout_templates
// so a same-named object elsewhere does not pass: both columns nullable with NO default (the old
// default 'intermediate' would give a template that says nothing a difficulty it does not have, and
// a length default would do the same for length), difficulty as text and duration_minutes as
// integer; and both checks, validated, compared IN FULL against the text Postgres stores for this
// migration's own checks, so a same-named check that allows another value, or one added NOT VALID,
// is refused. Each part is refused on its own (workoutTemplateNotSetMigration.pg.test.ts).
// NOT asserted: session_type and intent, which this migration does not touch; and that no check
// under ANOTHER name refuses NULL in either column (nothing in this repository adds one; a CHECK
// lets NULL through unless it says otherwise).
const EXPECTED_DIFFICULTY_CHECK =
  "CHECK (((difficulty IS NULL) OR (difficulty = ANY (ARRAY['beginner'::text, 'intermediate'::text, 'advanced'::text, 'elite'::text]))))";
const EXPECTED_DURATION_CHECK =
  'CHECK (((duration_minutes IS NULL) OR ((duration_minutes >= 1) AND (duration_minutes <= 180))))';

const READINESS_KEYS = [
  'table_ready',
  'difficulty_column_ready',
  'duration_column_ready',
  'difficulty_check_ready',
  'duration_check_ready',
];

const READINESS_QUERY = `
  select
    to_regclass('pilot.workout_templates') is not null as table_ready,
    exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.workout_templates')
         and a.attname = 'difficulty' and not a.attisdropped
         and a.atttypid = 'text'::regtype and not a.attnotnull and not a.atthasdef
    ) as difficulty_column_ready,
    exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.workout_templates')
         and a.attname = 'duration_minutes' and not a.attisdropped
         and a.atttypid = 'integer'::regtype and not a.attnotnull and not a.atthasdef
    ) as duration_column_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.workout_templates')
         and c.conname = 'pilot_workout_templates_difficulty_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = $1
    ) as difficulty_check_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.workout_templates')
         and c.conname = 'workout_templates_duration_minutes_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = $2
    ) as duration_check_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Dropping NOT NULL and swapping the checks take a brief exclusive lock on the templates
    // table, which the coach library and the plan builder read. Rather than queue every read
    // behind a long transaction already holding a lock there, give up and let the operator re-run
    // in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY, [EXPECTED_DIFFICULTY_CHECK, EXPECTED_DURATION_CHECK]);
    const row = readiness.rows[0];
    // Every named part must come back true; a part the read did not return counts as missing.
    const missing = row ? READINESS_KEYS.filter((key) => row[key] !== true) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`WORKOUT_TEMPLATE_NOT_SET_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_workout_template_not_set_migration.sql',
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
  console.log(`Applied workout template not set migration: ${migrationPath}`);
  console.log('PILOT WORKOUT TEMPLATE NOT SET MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT WORKOUT TEMPLATE NOT SET MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
