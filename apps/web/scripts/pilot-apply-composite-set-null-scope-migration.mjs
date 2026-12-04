import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the composite-set-null-scope migration (lane CAPDEL; plan
// docs/current/CAPDEL_PLAN.md, GO on PR #2438) inside one transaction: seven
// composite foreign keys get ON DELETE SET NULL (<pointer>) in place of the
// whole-key form that nulled organization_id. The operator names the host and
// database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-earned-choices-migration.mjs (#2419); logs server_version_num
// first, as pilot-apply-waiver-parent-fk-migration.mjs does, because the
// migration refuses below PostgreSQL 15.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

/**
 * The seven keys, each as it must stand once this migration has run:
 * [table, constraint, key columns, target table, target columns, the one
 * column SET NULL may null, the key columns that must stay NOT NULL].
 */
export const SCOPED_KEYS = {
  video_recording_session: [
    'pilot.video_sessions', 'video_sessions_recording_session_fk',
    ['organization_id', 'recording_session_id'],
    'pilot.recording_sessions', ['organization_id', 'recording_session_id'],
    'recording_session_id', ['organization_id'],
  ],
  video_capture_take: [
    'pilot.video_sessions', 'video_sessions_capture_take_fk',
    ['organization_id', 'capture_take_id'],
    'pilot.capture_takes', ['organization_id', 'capture_take_id'],
    'capture_take_id', ['organization_id'],
  ],
  execution_decision: [
    'pilot.intervention_executions', 'pilot_intervention_executions_decision_fk',
    ['organization_id', 'decision_id'],
    'pilot.shadow_decisions', ['organization_id', 'decision_id'],
    'decision_id', ['organization_id'],
  ],
  execution_session_run: [
    'pilot.intervention_executions', 'pilot_intervention_executions_session_run_fk',
    ['organization_id', 'session_run_id'],
    'pilot.session_script_runs', ['organization_id', 'run_id'],
    'session_run_id', ['organization_id'],
  ],
  recognition_standard: [
    'pilot.recognitions', 'pilot_recognitions_standard_fk',
    ['organization_id', 'standard_id'],
    'pilot.behavior_standards', ['organization_id', 'standard_id'],
    'standard_id', ['organization_id'],
  ],
  calibration_counter: [
    'pilot.calibration_annotation_events', 'pilot_calibration_events_counter_fk',
    ['organization_id', 'annotation_set_id', 'counter_against_event_id'],
    'pilot.calibration_annotation_events', ['organization_id', 'annotation_set_id', 'event_id'],
    'counter_against_event_id', ['organization_id', 'annotation_set_id'],
  ],
  calibration_defends: [
    'pilot.calibration_annotation_events', 'pilot_calibration_events_defends_fk',
    ['organization_id', 'annotation_set_id', 'defends_against_event_id'],
    'pilot.calibration_annotation_events', ['organization_id', 'annotation_set_id', 'event_id'],
    'defends_against_event_id', ['organization_id', 'annotation_set_id'],
  ],
};

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (values) => `array[${values.map(quote).join(', ')}]::text[]`;

/** A constraint's int2[] column list, as column names in key order. */
const namesOf = (columns, relation) => `array(
        select a.attname::text from unnest(${columns}) with ordinality as k(attnum, ord)
          join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.attnum
         order by k.ord
      )`;

// Readiness asserts the result, not the attempt, and reads the catalog rather
// than pg_get_constraintdef text, so search_path cannot change the answer.
// Per key, two parts, so a refusal names what is wrong:
//   <key>_scoped: the key exists by name on its table; it is a validated
//     foreign key to the right table, over the right columns on both sides,
//     MATCH SIMPLE, not deferrable, ON UPDATE NO ACTION, ON DELETE SET NULL
//     with exactly the pointer column in its list. A look-alike (CASCADE, the
//     whole-key form, a wider list, another target) is not ready.
//   <key>_columns: the columns the key must never null are still NOT NULL and
//     the pointer is still nullable. The first refuses the wrong "fix" for
//     23502 (a nullable organization_id is a tenancy hole); the second, a
//     pointer tightened to NOT NULL, where SET NULL would raise again.
const READINESS_KEYS = Object.keys(SCOPED_KEYS).flatMap((key) => [`${key}_scoped`, `${key}_columns`]);

const READINESS_QUERY = `
  select
${Object.entries(SCOPED_KEYS).map(([key, [table, name, columns, target, targetColumns, pointer, kept]]) => `    exists (
      select 1 from pg_constraint c
       where c.conname = ${quote(name)}
         and c.conrelid = to_regclass(${quote(table)})
         and c.contype = 'f'
         and c.convalidated
         and c.confrelid = to_regclass(${quote(target)})
         and ${namesOf('c.conkey', 'c.conrelid')} = ${textArray(columns)}
         and ${namesOf('c.confkey', 'c.confrelid')} = ${textArray(targetColumns)}
         and c.confmatchtype = 's'
         and not c.condeferrable
         and c.confupdtype = 'a'
         and c.confdeltype = 'n'
         and c.confdelsetcols is not null
         and ${namesOf('c.confdelsetcols', 'c.conrelid')} = ${textArray([pointer])}
    ) as ${key}_scoped,
    coalesce((
      select bool_and(a.attnotnull = (a.attname <> ${quote(pointer)}))
             and count(*) = ${kept.length + 1}
        from pg_attribute a
       where a.attrelid = to_regclass(${quote(table)})
         and a.attname = any(${textArray([...kept, pointer])})
         and a.attnum > 0 and not a.attisdropped
    ), false) as ${key}_columns`).join(',\n')}
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply drops and re-adds seven keys. Dropping a foreign key
    // takes ACCESS EXCLUSIVE on the table that holds it AND on the table it
    // points at, held to COMMIT, so the first apply blocks even plain reads of
    // nine tables until it is done (compositeSetNullScopeMigration.pg.test.ts
    // lists them from pg_locks), and each re-added key is checked against
    // every row. Two bounds, both local to this transaction:
    //  - lock_timeout: rather than queue behind a long transaction already
    //    holding one of those tables, with that table's traffic queued behind
    //    this one, give up after 10 seconds (LOCKTO-FIX, #2377);
    //  - statement_timeout: lock_timeout counts each lock on its own, so
    //    several waits in a row could stretch the time the earlier tables
    //    stay blocked; the whole apply gives up after 30 seconds.
    // Either way nothing is half-applied (one transaction) and the operator
    // re-runs in a quieter moment. A re-run (every release re-runs the `all`
    // list) drops and adds nothing and takes no table lock (the pg suite reads
    // pg_locks to show that too).
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    // Every named part must come back true; a part the read did not return
    // counts as missing.
    const missing = row ? READINESS_KEYS.filter((key) => row[key] !== true) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`COMPOSITE_SET_NULL_SCOPE_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_composite_set_null_scope_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  await client.connect();
  try {
    // Reported before the work: the migration refuses below PostgreSQL 15, and
    // a dispatch that fails should say what it was talking to.
    const version = await client.query('show server_version_num');
    console.log(`server_version_num: ${version.rows[0]?.server_version_num ?? 'unreadable'}`);
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied composite set null scope migration: ${migrationPath}`);
  console.log('PILOT COMPOSITE SET NULL SCOPE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT COMPOSITE SET NULL SCOPE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
