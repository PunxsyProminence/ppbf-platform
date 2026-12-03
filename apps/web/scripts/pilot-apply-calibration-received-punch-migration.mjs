import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the calibration-received-punch migration inside one transaction.
// The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const EVENTS = 'pilot.calibration_annotation_events';
const quote = (value) => `'${value.replace(/'/g, "''")}'`;

// Every piece this migration makes, each absent from a database it has not
// reached (calibrationReceivedPunch.pg.test.ts, "refuses a database the
// migration has not reached"; each piece alone missing is refused there too).
// A disabled trigger counts as missing.
//
// STACKED ON RP-1a: the two body-points guards and the three body-point-rules
// functions must already know boxing-ontology-0.5, or a 0.5 set could hold a
// received punch whose body points, stance and completeness no rule judges.
// So the release order (calibration-body-points and
// calibration-body-point-rules re-applied first) is checked, not trusted.
const CLAUSES = [
  ['received_from_column', `exists (select 1 from information_schema.columns
      where table_schema = 'pilot' and table_name = 'calibration_annotation_events'
        and column_name = 'received_from_event_id')`],
  ['class_vocab_check', `exists (select 1 from pg_constraint
      where conrelid = to_regclass(${quote(EVENTS)}) and contype = 'c'
        and conname = 'pilot_calibration_events_class_vocab'
        and pg_get_constraintdef(oid) like '%received_punch%')`],
  ['class_shape_check', `exists (select 1 from pg_constraint
      where conrelid = to_regclass(${quote(EVENTS)}) and contype = 'c'
        and conname = 'pilot_calibration_events_class_shape'
        and pg_get_constraintdef(oid) like '%received_punch%')`],
  // 0.1's two-class CHECK is gone, under its default name or by its definition.
  ['two_class_check_gone', `not exists (select 1 from pg_constraint
      where conrelid = to_regclass(${quote(EVENTS)}) and contype = 'c'
        and (conname = 'calibration_annotation_events_event_class_check'
          or pg_get_constraintdef(oid) like ${quote("CHECK ((event_class = ANY (ARRAY['punch'::text, 'defense'::text])))%")}))`],
  // Deleting the punch sets the link null; it never deletes the received event.
  ['received_from_fk_set_null', `exists (select 1 from pg_constraint
      where conrelid = to_regclass(${quote(EVENTS)}) and contype = 'f'
        and conname = 'pilot_calibration_events_received_from_fk'
        and confdeltype = 'n')`],
  ['one_received_per_punch_index', `exists (select 1 from pg_index
      where indexrelid = to_regclass('pilot.idx_calibration_events_one_received_per_punch')
        and indisunique)`],
  ['received_punch_guard_trigger', `exists (select 1 from pg_trigger
      where tgrelid = to_regclass(${quote(EVENTS)})
        and tgname = 'pilot_calibration_events_received_punch_guard'
        and not tgisinternal and tgenabled <> 'D')`],
  ...[
    'calibration_body_moments_guard',
    'calibration_body_points_guard',
    'calibration_event_stance_labels_guard',
    'calibration_annotation_events_body_point_rules',
    'calibration_annotation_sets_body_point_rules',
  ].map((fn) => [`${fn}_knows_0_5`, `exists (select 1 from pg_proc
      where oid = to_regprocedure(${quote(`pilot.${fn}()`)})
        and prosrc like ${quote("%'boxing-ontology-0.5'%")})`]),
];

const READINESS_QUERY = `select ${CLAUSES.map(([name, clause]) => `${clause} as ${name}`).join(', ')}`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Every apply, re-runs included, drops and re-adds the class CHECK constraints on the
    // events table (an ACCESS EXCLUSIVE lock, re-checking every row) and drops and creates its
    // guard trigger; the first apply also adds the column, the link and the index. Rather than queue behind a long
    // transaction already holding a lock on a calibration table, give up after 10 s; the operator
    // re-runs in a quieter moment. Nothing is half-applied: the timeout throws, the catch rolls
    // back, and the whole migration is one transaction (the form of
    // pilot-apply-pathway-catalog-migration.mjs, #2345).
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    // A refusal names each rule the database is missing, as
    // pilot-apply-athlete-placement-lane-migration.mjs does.
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`CALIBRATION_RECEIVED_PUNCH_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_calibration_received_punch_migration.sql',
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
  console.log('PILOT CALIBRATION RECEIVED PUNCH MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT CALIBRATION RECEIVED PUNCH MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
