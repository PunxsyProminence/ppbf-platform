import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the SHADOW knowledge ladder migration (build item 13: snapshot and supersession tables) inside one transaction. The operator
// names the host and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const SNAPSHOTS = 'pilot.knowledge_ladder_snapshots';
const SUPERSESSIONS = 'pilot.knowledge_ladder_supersessions';

// Definitions are compared with whitespace and parentheses removed on both sides, so a PostgreSQL version that prints an
// expression with other spacing or bracketing (production runs 16, the test harness 18) still matches, and one that admits another
// word, keys other columns or cascades differently does not.
const normalized = (sql) => `regexp_replace(${sql}, '[[:space:]()]+', '', 'g')`;
const literal = (text) => `'${text.replace(/'/g, "''")}'`;

// A constraint by name ON its table, of this kind, validated, defined as this migration defines it.
const constraintReady = (table, name, type, definition) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${table}') and c.conname = 'pilot_knowledge_ladder_${name}' and c.contype = '${type}' and c.convalidated
         and ${normalized('pg_get_constraintdef(c.oid)')} = ${normalized(literal(definition))}
    )`;

// Every column, in order, with its type and nullability, and no other.
const columnsReady = (table, columns) => `coalesce((
      select string_agg(attname || ' ' || format_type(atttypid, atttypmod) || case when attnotnull then ' not null' else '' end, ', ' order by attnum)
        from pg_attribute where attrelid = to_regclass('${table}') and attnum > 0 and not attisdropped
    ), '') = ${literal(columns)}`;

const indexReady = (name, definition) => `coalesce(${normalized(`pg_get_indexdef(to_regclass('pilot.${name}'))`)}, '') = ${normalized(literal(definition))}`;

// A trigger by name ON its table, firing in ordinary sessions and calling the named function: BEFORE (2) ROW (1) on INSERT (4),
// DELETE (8) and UPDATE (16); or BEFORE (2) STATEMENT (no 1) on TRUNCATE (32).
const triggerReady = (table, trigger, fn, truncate = false) => `exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${table}') and t.tgname = '${trigger}' and not t.tgisinternal and t.tgenabled in ('O', 'A')
         and t.tgfoid = to_regprocedure('${fn}')
         and ${truncate ? '(t.tgtype & 3) = 2 and (t.tgtype & 32) = 32' : '(t.tgtype & 3) = 3 and (t.tgtype & 28) = 28'}
    )`;

const TS = 'timestamp with time zone';
const SNAPSHOT_COLUMNS = `organization_id text not null, snapshot_id uuid not null, athlete_id text not null, behaviour_key text not null, policy_kind text not null, policy_id uuid not null, policy_version integer not null, calibration_policy_id uuid, calibration_policy_version integer, evidence_cutoff ${TS} not null, algorithm_version text not null, admitted_observation_ids uuid[] not null, tier text, intervention_id text, outcome_id text, pattern_snapshot_id uuid, lesson_label text, ruling_c_verdict text, mann_whitney_nap_verdict text, dual_criterion_verdict text, evaluation jsonb not null, created_at ${TS} not null`;
const SUPERSESSION_COLUMNS = `organization_id text not null, superseded_snapshot_id uuid not null, superseding_snapshot_id uuid not null, recorded_at ${TS} not null`;

const SINGLE_CASE = "ARRAY['effect_supported'::text, 'no_effect_detected'::text, 'insufficient_evidence'::text, 'baseline_unstable'::text]";
const ladderKey = (column, onDelete) =>
  `FOREIGN KEY (organization_id, ${column}) REFERENCES pilot.knowledge_ladder_snapshots(organization_id, snapshot_id)${onDelete}`;
const gymKey = 'FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE';
const CONSTRAINTS = [
  [SNAPSHOTS, 'snapshots_pkey', 'p', 'PRIMARY KEY (organization_id, snapshot_id)'],
  [SNAPSHOTS, 'snapshots_organization_fk', 'f', gymKey],
  [SNAPSHOTS, 'snapshots_athlete_fk', 'f', 'FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE'],
  [SNAPSHOTS, 'snapshots_key_fk', 'f', 'FOREIGN KEY (organization_id, behaviour_key) REFERENCES pilot.behaviour_keys(organization_id, behaviour_key)'],
  [SNAPSHOTS, 'snapshots_policy_fk', 'f', 'FOREIGN KEY (organization_id, policy_id) REFERENCES pilot.learning_policies(organization_id, policy_id)'],
  [SNAPSHOTS, 'snapshots_calibration_fk', 'f', 'FOREIGN KEY (organization_id, calibration_policy_id) REFERENCES pilot.learning_policies(organization_id, policy_id)'],
  [SNAPSHOTS, 'snapshots_intervention_fk', 'f', 'FOREIGN KEY (organization_id, intervention_id) REFERENCES pilot.intervention_executions(organization_id, execution_id) ON DELETE CASCADE'],
  [SNAPSHOTS, 'snapshots_outcome_fk', 'f', 'FOREIGN KEY (organization_id, outcome_id) REFERENCES pilot.intervention_outcome_reviews(organization_id, review_id) ON DELETE CASCADE'],
  [SNAPSHOTS, 'snapshots_pattern_fk', 'f', ladderKey('pattern_snapshot_id', '')],
  [SNAPSHOTS, 'snapshots_kind_check', 'c', "CHECK ((policy_kind = ANY (ARRAY['pattern_formation'::text, 'athlete_lesson'::text])))"],
  [SNAPSHOTS, 'snapshots_tier_check', 'c', "CHECK ((tier = ANY (ARRAY['emerging'::text, 'pattern'::text, 'established'::text])))"],
  [SNAPSHOTS, 'snapshots_label_check', 'c', "CHECK ((lesson_label = ANY (ARRAY['improved_after'::text, 'likely_worked'::text, 'worked_replicated'::text])))"],
  [SNAPSHOTS, 'snapshots_verdicts_check', 'c', `CHECK (((ruling_c_verdict = ANY (${SINGLE_CASE})) AND (mann_whitney_nap_verdict = ANY (${SINGLE_CASE}))`
    + " AND (dual_criterion_verdict = ANY (ARRAY['effect'::text, 'no_effect'::text, 'too_few_points'::text, 'baseline_already_improving'::text]))))"],
  [SNAPSHOTS, 'snapshots_shape_check', 'c', "CHECK ( CASE policy_kind WHEN 'pattern_formation'::text THEN ((intervention_id IS NULL) AND"
    + ' (outcome_id IS NULL) AND (pattern_snapshot_id IS NULL) AND (lesson_label IS NULL) AND (ruling_c_verdict IS NULL) AND (mann_whitney_nap_verdict IS NULL)'
    + ' AND (dual_criterion_verdict IS NULL)) ELSE ((tier IS NULL) AND (intervention_id IS NOT NULL) AND ((ruling_c_verdict IS NULL) ='
    + ' (mann_whitney_nap_verdict IS NULL)) AND ((ruling_c_verdict IS NULL) = (dual_criterion_verdict IS NULL))) END)'],
  [SNAPSHOTS, 'snapshots_ruling_c_check', 'c', "CHECK (((ruling_c_verdict = CASE WHEN ((mann_whitney_nap_verdict = 'insufficient_evidence'::text)"
    + " OR (dual_criterion_verdict = 'too_few_points'::text)) THEN 'insufficient_evidence'::text WHEN ((mann_whitney_nap_verdict = 'baseline_unstable'::text)"
    + " OR (dual_criterion_verdict = 'baseline_already_improving'::text)) THEN 'baseline_unstable'::text WHEN ((mann_whitney_nap_verdict = 'effect_supported'::text)"
    + " AND (dual_criterion_verdict = 'effect'::text)) THEN 'effect_supported'::text ELSE 'no_effect_detected'::text END) AND ((lesson_label IS NULL) OR"
    + " ((COALESCE(ruling_c_verdict, ''::text) = 'effect_supported'::text) AND (pattern_snapshot_id IS NOT NULL) AND (outcome_id IS NOT NULL)))))"],
  // D2 and D5 until item 15 lands the v2 lesson bar: no label, and ruling C's verdict is none or an abstention.
  [SNAPSHOTS, 'snapshots_lesson_hold_check', 'c', "CHECK (((lesson_label IS NULL) AND ((ruling_c_verdict IS NULL)"
    + " OR (ruling_c_verdict = ANY (ARRAY['insufficient_evidence'::text, 'baseline_unstable'::text])))))"],
  [SNAPSHOTS, 'snapshots_tier_evidence_check', 'c',
    'CHECK (((tier IS NULL) OR ((calibration_policy_id IS NOT NULL) AND (cardinality(admitted_observation_ids) > 0))))'],
  [SNAPSHOTS, 'snapshots_record_check', 'c', "CHECK (((array_position(admitted_observation_ids, NULL::uuid) IS NULL) AND (algorithm_version ~"
    + " '^[^[:space:]]+$'::text) AND (jsonb_typeof(evaluation) = 'object'::text) AND ((calibration_policy_id IS NULL) = (calibration_policy_version IS NULL))))"],
  [SUPERSESSIONS, 'supersessions_pkey', 'p', 'PRIMARY KEY (organization_id, superseded_snapshot_id)'],
  [SUPERSESSIONS, 'supersessions_organization_fk', 'f', gymKey],
  [SUPERSESSIONS, 'supersessions_superseded_fk', 'f', ladderKey('superseded_snapshot_id', ' ON DELETE CASCADE')],
  [SUPERSESSIONS, 'supersessions_superseding_fk', 'f', ladderKey('superseding_snapshot_id', ' DEFERRABLE INITIALLY DEFERRED')],
  [SUPERSESSIONS, 'supersessions_not_self_check', 'c', 'CHECK ((superseded_snapshot_id <> superseding_snapshot_id))'],
];

const INDEXES = [
  ['idx_knowledge_ladder_snapshots_subject', `CREATE INDEX idx_knowledge_ladder_snapshots_subject ON ${SNAPSHOTS} USING btree (organization_id, athlete_id, behaviour_key, policy_kind, created_at DESC)`],
  ['idx_knowledge_ladder_snapshots_intervention', `CREATE INDEX idx_knowledge_ladder_snapshots_intervention ON ${SNAPSHOTS} USING btree (organization_id, intervention_id) WHERE (intervention_id IS NOT NULL)`],
  ['idx_knowledge_ladder_snapshots_outcome', `CREATE INDEX idx_knowledge_ladder_snapshots_outcome ON ${SNAPSHOTS} USING btree (organization_id, outcome_id) WHERE (outcome_id IS NOT NULL)`],
  ['idx_knowledge_ladder_snapshots_pattern', `CREATE INDEX idx_knowledge_ladder_snapshots_pattern ON ${SNAPSHOTS} USING btree (organization_id, pattern_snapshot_id) WHERE (pattern_snapshot_id IS NOT NULL)`],
  ['idx_knowledge_ladder_supersessions_superseding', `CREATE INDEX idx_knowledge_ladder_supersessions_superseding ON ${SUPERSESSIONS} USING btree (organization_id, superseding_snapshot_id)`],
];

// Readiness asserts the result, not the attempt. Each name says which object failed.
const READINESS_QUERY = `
  select
    ${columnsReady(SNAPSHOTS, SNAPSHOT_COLUMNS)} as snapshots_columns_ready,
    ${columnsReady(SUPERSESSIONS, SUPERSESSION_COLUMNS)} as supersessions_columns_ready,
    ${CONSTRAINTS.map(([table, name, type, definition]) => `${constraintReady(table, name, type, definition)} as ${name}_ready`).join(',\n    ')},
    ${INDEXES.map(([name, definition]) => `${indexReady(name, definition)} as ${name.replace('idx_knowledge_ladder_', '')}_index_ready`).join(',\n    ')},
    to_regprocedure('pilot.knowledge_ladder_lock(text, text, text)') is not null as lock_ready,
    to_regprocedure('pilot.knowledge_ladder_established_in_context(text, uuid)') is not null as established_in_context_ready,
    ${triggerReady(SNAPSHOTS, 'trg_knowledge_ladder_snapshots_guard', 'pilot.knowledge_ladder_snapshots_guard()')} as snapshots_guard_ready,
    ${triggerReady(SUPERSESSIONS, 'trg_knowledge_ladder_supersessions_guard', 'pilot.knowledge_ladder_supersessions_guard()')} as supersessions_guard_ready,
    ${triggerReady(SNAPSHOTS, 'trg_knowledge_ladder_snapshots_no_truncate', 'pilot.knowledge_ladder_truncate_guard()', true)} as snapshots_truncate_guard_ready,
    ${triggerReady(SUPERSESSIONS, 'trg_knowledge_ladder_supersessions_no_truncate', 'pilot.knowledge_ladder_truncate_guard()', true)} as supersessions_truncate_guard_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // On the first apply each new foreign key takes a ShareRowExclusiveLock on the table it points at (organizations, athletes,
    // behaviour_keys, learning_policies, intervention_executions, intervention_outcome_reviews), held to commit: their writes wait a
    // moment. Rather than queue behind a long transaction, give up after 10 s and let the operator re-run. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // pg_get_constraintdef leaves out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`KNOWLEDGE_LADDER_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql',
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
  console.log(`Applied knowledge ladder migration: ${migrationPath}`);
  console.log('PILOT KNOWLEDGE LADDER MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT KNOWLEDGE LADDER MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
