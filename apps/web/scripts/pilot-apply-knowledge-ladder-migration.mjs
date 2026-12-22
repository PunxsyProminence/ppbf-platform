import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the SHADOW knowledge ladder migration (build item 13: snapshot, supersession and lesson-confirmation tables) inside one
// transaction. The operator names the host and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const SNAPSHOTS = 'pilot.knowledge_ladder_snapshots';
const SUPERSESSIONS = 'pilot.knowledge_ladder_supersessions';
const CONFIRMATIONS = 'pilot.knowledge_ladder_lesson_confirmations';

// A constraint by name ON its table, of this kind, validated, and exactly the text PostgreSQL prints for this migration's own
// (whitespace collapsed): a same-named check that admits another word, or a key that cascades differently, fails.
const constraintReady = (table, name, type, definition) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${table}') and c.conname = 'pilot_knowledge_ladder_${name}' and c.contype = '${type}' and c.convalidated
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g') = '${definition.replace(/'/g, "''")}'
    )`;

// A trigger by name ON its table: BEFORE (2), ROW (1), firing in ordinary sessions, calling the named function, on INSERT (4),
// DELETE (8) and UPDATE (16).
const guardReady = (table, trigger, fn) => `exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${table}') and t.tgname = '${trigger}' and not t.tgisinternal
         and t.tgenabled in ('O', 'A') and (t.tgtype & 3) = 3 and (t.tgtype & 28) = 28 and t.tgfoid = to_regprocedure('${fn}')
    )`;

const VERDICTS = "ARRAY['effect_supported'::text, 'no_effect_detected'::text, 'insufficient_evidence'::text, 'baseline_unstable'::text]";
const ladderKey = (column, onDelete = ' ON DELETE CASCADE') =>
  `FOREIGN KEY (organization_id, ${column}) REFERENCES pilot.knowledge_ladder_snapshots(organization_id, snapshot_id)${onDelete}`;
const CONSTRAINTS = [
  [SNAPSHOTS, 'snapshots_pkey', 'p', 'PRIMARY KEY (organization_id, snapshot_id)'],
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
  [SNAPSHOTS, 'snapshots_verdicts_check', 'c', `CHECK (((ruling_c_verdict = ANY (${VERDICTS})) AND (mann_whitney_nap_verdict = ANY (${VERDICTS}))`
    + " AND (dual_criterion_verdict = ANY (ARRAY['effect'::text, 'no_effect'::text, 'too_few_points'::text, 'baseline_already_improving'::text]))))"],
  [SNAPSHOTS, 'snapshots_shape_check', 'c', "CHECK ( CASE policy_kind WHEN 'pattern_formation'::text THEN ((intervention_id IS NULL) AND"
    + ' (outcome_id IS NULL) AND (pattern_snapshot_id IS NULL) AND (lesson_label IS NULL) AND (ruling_c_verdict IS NULL) AND (mann_whitney_nap_verdict IS NULL)'
    + ' AND (dual_criterion_verdict IS NULL)) ELSE ((tier IS NULL) AND (intervention_id IS NOT NULL) AND ((ruling_c_verdict IS NULL) ='
    + ' (mann_whitney_nap_verdict IS NULL)) AND ((ruling_c_verdict IS NULL) = (dual_criterion_verdict IS NULL))) END)'],
  [SNAPSHOTS, 'snapshots_ruling_c_check', 'c', "CHECK ((((ruling_c_verdict = 'effect_supported'::text) = ((mann_whitney_nap_verdict ="
    + " 'effect_supported'::text) AND (dual_criterion_verdict = 'effect'::text))) AND ((lesson_label IS NULL) OR ((COALESCE(ruling_c_verdict,"
    + " ''::text) = 'effect_supported'::text) AND (pattern_snapshot_id IS NOT NULL)))))"],
  [SNAPSHOTS, 'snapshots_record_check', 'c', "CHECK (((array_position(admitted_observation_ids, NULL::uuid) IS NULL) AND (algorithm_version ~"
    + " '^[^[:space:]]+$'::text) AND (jsonb_typeof(evaluation) = 'object'::text) AND ((calibration_policy_id IS NULL) = (calibration_policy_version IS NULL))))"],
  [SUPERSESSIONS, 'supersessions_pkey', 'p', 'PRIMARY KEY (organization_id, superseded_snapshot_id)'],
  [SUPERSESSIONS, 'supersessions_superseded_fk', 'f', ladderKey('superseded_snapshot_id')],
  [SUPERSESSIONS, 'supersessions_superseding_fk', 'f', ladderKey('superseding_snapshot_id')],
  [SUPERSESSIONS, 'supersessions_not_self_check', 'c', 'CHECK ((superseded_snapshot_id <> superseding_snapshot_id))'],
  [CONFIRMATIONS, 'confirmations_pkey', 'p', 'PRIMARY KEY (organization_id, confirmation_id)'],
  [CONFIRMATIONS, 'confirmations_snapshot_fk', 'f', ladderKey('snapshot_id')],
  [CONFIRMATIONS, 'confirmations_confirmer_fk', 'f', 'FOREIGN KEY (confirmed_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL'],
  [CONFIRMATIONS, 'confirmations_once_key', 'u', 'UNIQUE (organization_id, snapshot_id, confirmed_by_account_id)'],
  [CONFIRMATIONS, 'confirmations_role_check', 'c', "CHECK ((confirmed_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))"],
];

// Readiness asserts the result, not the attempt. Each name says which object failed.
const READINESS_QUERY = `
  select
    ${CONSTRAINTS.map(([table, name, type, definition]) => `${constraintReady(table, name, type, definition)} as ${name}_ready`).join(',\n    ')},
    to_regclass('pilot.idx_knowledge_ladder_snapshots_subject') is not null as subject_index_ready,
    to_regclass('pilot.idx_knowledge_ladder_snapshots_intervention') is not null as intervention_index_ready,
    to_regclass('pilot.idx_knowledge_ladder_supersessions_superseding') is not null as superseding_index_ready,
    to_regprocedure('pilot.knowledge_ladder_lock(text, text, text)') is not null as lock_ready,
    ${guardReady(SNAPSHOTS, 'trg_knowledge_ladder_snapshots_guard', 'pilot.knowledge_ladder_snapshots_guard()')} as snapshots_guard_ready,
    ${guardReady(SUPERSESSIONS, 'trg_knowledge_ladder_supersessions_guard', 'pilot.knowledge_ladder_supersessions_guard()')} as supersessions_guard_ready,
    ${guardReady(CONFIRMATIONS, 'trg_knowledge_ladder_lesson_confirmations_guard', 'pilot.knowledge_ladder_lesson_confirmations_guard()')} as confirmations_guard_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Foreign keys onto pilot.athletes, the bars and the intervention ledger take a lock on each on the first apply; rather than
    // queue behind a long transaction, give up and let the operator re-run in a quieter moment. Nothing is half-applied.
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
