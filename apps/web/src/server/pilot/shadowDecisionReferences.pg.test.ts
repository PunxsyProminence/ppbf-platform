// Real PostgreSQL-backed test for the cross-athlete references a SHADOW
// decision or near miss may carry (CL-A16).
//
// recordDecision looked up the referenced recommendation by organization and
// id alone, and flagNearMiss stored whatever decisionId it was handed. The
// routes only clear the athlete named in the body, so a coach could pin their
// own athlete's decision to another child's recommendation (and read that
// recommendation's status off the 409), or their own athlete's near miss to
// another child's decision. The fix is one athlete predicate per lookup; a
// mock would pass whether or not it is there, so this runs real SQL. Every
// refusal sits beside a positive control built from the same fixtures.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-refs-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_shadow_refs';

// Mirror of MIGRATION_FILES in scripts/pilot-apply-shadow-runtime-migration.mjs.
const SHADOW_RUNTIME_MIGRATION_FILES = [
  'pilot_slice_postgres_shadow_runtime_migration.sql',
  'pilot_slice_postgres_shadow_formula_foundation_migration.sql',
  'pilot_slice_postgres_shadow_evidence_migration.sql',
  'pilot_slice_postgres_shadow_job_lease_migration.sql',
  'pilot_slice_postgres_board_role_migration.sql',
  'pilot_slice_postgres_shadow_decision_loop_migration.sql',
  'pilot_slice_postgres_shadow_chunk_embedding_migration.sql',
];

const ORG_ID = 'org-shadow-refs';
const OTHER_ORG_ID = 'org-shadow-refs-other';
const COACH_ID = 'acct-shadow-refs-coach';
const OTHER_COACH_ID = 'acct-shadow-refs-other-coach';
// The other organization's athlete deliberately carries the SAME athlete_id
// string: athlete ids are only unique per organization.
const ATHLETE_ID = 'ATH-SR-1';
const OTHER_ATHLETE_ID = 'ATH-SR-2';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let decisions: typeof import('./shadowDecisions');
let nearMisses: typeof import('./shadowNearMisses');
let db: typeof import('./db');
let ownRecommendationId: string;
let otherAthleteRecommendationId: string;
let otherOrgRecommendationId: string;
let ownDecisionId: string;
let otherAthleteDecisionId: string;
let otherOrgDecisionId: string;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

beforeAll(async () => {
  PG_PORT = await findFreePort();

  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);

    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });

    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
  for (const file of SHADOW_RUNTIME_MIGRATION_FILES) {
    await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }
  // recordDecision reads the athlete's medical status to record it with the
  // decision (issue #1474), and that read needs expires_at.
  await migrateClient.query(
    await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_medical_clearance_expiry_migration.sql'), 'utf8'),
  );
  for (const [org, coach] of [[ORG_ID, COACH_ID], [OTHER_ORG_ID, OTHER_COACH_ID]]) {
    await migrateClient.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
    await migrateClient.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
      [coach, org],
    );
  }

  // pilot.athletes declares created_at/updated_at NOT NULL with no defaults.
  const athlete = (org: string, athleteId: string, coach: string) => migrateClient.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $2, '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [org, athleteId, coach],
  );
  await athlete(ORG_ID, ATHLETE_ID, COACH_ID);
  await athlete(ORG_ID, OTHER_ATHLETE_ID, COACH_ID);
  await athlete(OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID);
  // A status on file for the reference cases below. The medical status no
  // longer refuses anything (issue #1474), so a refusal there can only come
  // from the reference check.
  await migrateClient.query(
    `insert into pilot.shadow_medical_administrative_status
       (organization_id, athlete_id, status, set_by_account_id, set_by_role)
     values ($1, $2, 'cleared', $3, 'coach')`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );

  const recommendation = async (org: string, athleteId: string, coach: string) => (
    await migrateClient.query<{ recommendation_id: string }>(
      `insert into pilot.shadow_recommendations
         (organization_id, athlete_id, recommendation_text, expected_outcome, created_by_account_id, expires_at)
       values ($1, $2, 'Lighter week', 'Readiness recovers', $3, now() + interval '7 days')
       returning recommendation_id`,
      [org, athleteId, coach],
    )
  ).rows[0].recommendation_id;
  ownRecommendationId = await recommendation(ORG_ID, ATHLETE_ID, COACH_ID);
  otherAthleteRecommendationId = await recommendation(ORG_ID, OTHER_ATHLETE_ID, COACH_ID);
  otherOrgRecommendationId = await recommendation(OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID);

  const decision = async (org: string, athleteId: string, coach: string) => (
    await migrateClient.query<{ decision_id: string }>(
      `insert into pilot.shadow_decisions
         (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
       values ($1, $2, 'Hold sparring one week', 'Contact exposure returns to baseline', $3, 'coach')
       returning decision_id`,
      [org, athleteId, coach],
    )
  ).rows[0].decision_id;
  ownDecisionId = await decision(ORG_ID, ATHLETE_ID, COACH_ID);
  otherAthleteDecisionId = await decision(ORG_ID, OTHER_ATHLETE_ID, COACH_ID);
  otherOrgDecisionId = await decision(OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID);
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  db = await import('./db');
  decisions = await import('./shadowDecisions');
  nearMisses = await import('./shadowNearMisses');
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
});

async function count(table: 'shadow_decisions' | 'shadow_near_misses'): Promise<number> {
  const row = await db.queryOne<{ n: string }>(`select count(*)::text as n from pilot.${table}`);
  return Number(row?.n ?? 0);
}

function decide(recommendationId: string) {
  return decisions.recordDecision({
    organizationId: ORG_ID,
    athleteId: ATHLETE_ID,
    recommendationId,
    decisionText: 'Take the lighter week',
    expectedOutcome: 'Readiness recovers',
    decidedByAccountId: COACH_ID,
    decidedByRole: 'coach',
  });
}

function flag(decisionId: string) {
  return nearMisses.flagNearMiss({
    organizationId: ORG_ID,
    athleteId: ATHLETE_ID,
    decisionId,
    description: 'Sparred while the hold was being discussed',
    severity: 'low',
    detectedByAccountId: COACH_ID,
    detectedByRole: 'coach',
  });
}

describe('recordDecision: the referenced recommendation must be about the same athlete', () => {
  test("refuses another athlete's recommendation exactly as it refuses a missing one", async () => {
    const before = await count('shadow_decisions');
    const refusal = await decide(otherAthleteRecommendationId).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(decisions.RecommendationNotActionableError);
    // 'not_found', not 'provisional': the 409 must not read out the status of
    // a recommendation about a child the caller was never cleared for.
    expect((refusal as InstanceType<typeof decisions.RecommendationNotActionableError>).recommendationStatus)
      .toBe('not_found');
    expect(await count('shadow_decisions')).toBe(before);
  });

  test("refuses another organization's recommendation for a same-named athlete", async () => {
    const before = await count('shadow_decisions');
    const refusal = await decide(otherOrgRecommendationId).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(decisions.RecommendationNotActionableError);
    expect(await count('shadow_decisions')).toBe(before);
  });

  test("positive control: the athlete's own recommendation is accepted", async () => {
    const row = await decide(ownRecommendationId);
    expect(row.recommendation_id).toBe(ownRecommendationId);
    expect(row.athlete_id).toBe(ATHLETE_ID);
  });
});

describe('flagNearMiss: the referenced decision must be about the same athlete', () => {
  test("refuses another athlete's decision and writes nothing", async () => {
    const before = await count('shadow_near_misses');
    await expect(flag(otherAthleteDecisionId)).rejects.toMatchObject({ status: 404 });
    expect(await count('shadow_near_misses')).toBe(before);
  });

  test("refuses another organization's decision and writes nothing", async () => {
    const before = await count('shadow_near_misses');
    await expect(flag(otherOrgDecisionId)).rejects.toMatchObject({ status: 404 });
    expect(await count('shadow_near_misses')).toBe(before);
  });

  test('refuses a decision id that does not exist, the same way', async () => {
    await expect(flag('99999999-9999-4999-8999-999999999999')).rejects.toMatchObject({ status: 404 });
  });

  test("positive control: the athlete's own decision is accepted", async () => {
    const row = await flag(ownDecisionId);
    expect(row.decision_id).toBe(ownDecisionId);
  });

  test('positive control: a near miss with no decision is still accepted', async () => {
    const row = await nearMisses.flagNearMiss({
      organizationId: ORG_ID,
      athleteId: ATHLETE_ID,
      description: 'No decision attached',
      severity: 'low',
      detectedByAccountId: COACH_ID,
      detectedByRole: 'coach',
    });
    expect(row.decision_id).toBeNull();
  });
});

describe('createProvisionalRecommendation: a cited formula result must be this gym\'s, about the same athlete', () => {
  let service: typeof import('./shadowRecommendations');
  const recommend = (sourceFormulaResultId?: string) => service.createProvisionalRecommendation({
    organizationId: ORG_ID,
    athleteId: ATHLETE_ID,
    sourceFormulaResultId,
    recommendationText: 'Ease the next session.',
    expectedOutcome: 'Load settles within a week.',
    createdByAccountId: COACH_ID,
    createdByRole: 'coach',
  });
  const stored = async () => (await db.queryOne<{ n: number }>('select count(*)::int as n from pilot.shadow_recommendations'))?.n;

  beforeAll(async () => {
    service = await import('./shadowRecommendations');
    for (const [resultId, organizationId, athleteId] of [
      ['result-own', ORG_ID, ATHLETE_ID],
      ['result-no-one', ORG_ID, null],
      ['result-other-athlete', ORG_ID, OTHER_ATHLETE_ID],
      // The same athlete id string, in the other gym.
      ['result-other-gym', OTHER_ORG_ID, ATHLETE_ID],
    ]) {
      await db.query(
        `insert into pilot.shadow_formula_results
           (result_id, calculation_key, formula_id, formula_version, output_key, policy_version,
            parameters, organization_id, athlete_id, context_id, numeric_value, unit, computed_at,
            input_observation_ids, provenance, validation_state, hard_blocks, warnings,
            confidence, completeness, worst_source_quality, unavailable_reason, human_review_required)
         values ($1, $1, 'MVP-03', '1.0.0', 'accuracy', 'policy-1', '{}'::jsonb, $2, $3, 'ctx-1', 45, 'percent', now(),
                 array['obs-1'], '[]'::jsonb, 'valid', '{}', '{}', 'MODERATE', 1, 'moderate', null, false)`,
        [resultId, organizationId, athleteId],
      );
    }
  });

  test.each([
    ["another gym's result for a same-named athlete", 'result-other-gym'],
    ["another athlete's result in this gym", 'result-other-athlete'],
    ['a result that does not exist', 'result-missing'],
    // Nothing saves such a result (requireFormulaResultScope), so none is accepted here.
    ['a result about no one athlete', 'result-no-one'],
  ])('refuses %s and writes nothing', async (_label, resultId) => {
    const before = await stored();
    await expect(recommend(resultId)).rejects.toMatchObject({ status: 404, code: 'SHADOW_RECOMMENDATION_SOURCE_NOT_FOUND' });
    expect(await stored()).toBe(before);
  });

  test.each([
    ["the athlete's own result", 'result-own'],
    ['no result at all', undefined],
  ])('positive control: %s is accepted', async (_label, resultId) => {
    expect((await recommend(resultId)).source_formula_result_id).toBe(resultId ?? null);
  });
});

// Issue #1474 (Jason, OD-2026-10-10-004 to -007: "let the coach make those
// assements"). A decision, and creating or deciding a recommendation, is never
// refused for the athlete's medical administrative status. The status on file
// is stored with the record: the decision row's medical_status_snapshot_id and
// the audit entry's after_state. Run against real SQL, so the stored snapshot
// and the joined read-back are the database's, not a mock's.
describe('the medical status on file is recorded with the decision, never a reason to refuse it', () => {
  const STATES: Array<[string, string | null, string]> = [
    // [athlete, stored status (null = none), what was on file]
    ['ATH-MS-NONE', null, 'no_record'],
    ['ATH-MS-PENDING', 'pending', 'pending'],
    ['ATH-MS-NOTCLEARED', 'not_cleared', 'not_cleared'],
    ['ATH-MS-RESTRICTED', 'restricted', 'restricted'],
    ['ATH-MS-LAPSED', 'cleared-lapsed', 'cleared_expired'],
  ];
  const statusIds = new Map<string, string | null>();
  let recommendations: typeof import('./shadowRecommendations');

  beforeAll(async () => {
    recommendations = await import('./shadowRecommendations');
    for (const [athleteId, stored] of STATES) {
      await db.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, $2, '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [ORG_ID, athleteId, COACH_ID],
      );
      if (stored === null) {
        statusIds.set(athleteId, null);
        continue;
      }
      const row = await db.queryOne<{ status_id: string }>(
        `insert into pilot.shadow_medical_administrative_status
           (organization_id, athlete_id, status, set_by_account_id, set_by_role, effective_at, expires_at)
         values ($1, $2, $3, $4, 'coach', now() - interval '10 days',
                 case when $5::boolean then now() - interval '1 day' else null end)
         returning status_id`,
        [ORG_ID, athleteId, stored === 'cleared-lapsed' ? 'cleared' : stored, COACH_ID, stored === 'cleared-lapsed'],
      );
      statusIds.set(athleteId, row?.status_id ?? null);
    }
  });

  const auditAfter = async (entityType: string, entityId: string) => (await db.queryOne<{ after_state: Record<string, unknown> }>(
    `select after_state from pilot.shadow_audit_entries
     where organization_id = $1 and entity_type = $2 and entity_id = $3
     order by created_at desc limit 1`,
    [ORG_ID, entityType, entityId],
  ))?.after_state;

  test.each(STATES)('%s: the decision is recorded, carrying the status that was on file', async (athleteId, _stored, word) => {
    const row = await decisions.recordDecision({
      organizationId: ORG_ID,
      athleteId,
      decisionText: 'Easy skipping only today; recheck next session.',
      expectedOutcome: 'Calf tightness settles by next session.',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    });

    expect(row.medical_status_snapshot_id).toBe(statusIds.get(athleteId));
    expect(await auditAfter('decision', row.decision_id)).toMatchObject({
      medicalStatusOnFile: word,
      medicalStatusId: statusIds.get(athleteId),
    });
    const [listed] = await decisions.listDecisions(ORG_ID, athleteId);
    expect(listed).toMatchObject({ decision_id: row.decision_id, medical_status_on_file: word });
  });

  test('a recommendation is created and decided for an athlete with no status on file, each audit naming it', async () => {
    const created = await recommendations.createProvisionalRecommendation({
      organizationId: ORG_ID,
      athleteId: 'ATH-MS-NONE',
      recommendationText: 'Light skipping only.',
      expectedOutcome: 'No pain next session.',
      createdByAccountId: COACH_ID,
      createdByRole: 'coach',
    });
    expect(await auditAfter('recommendation', created.recommendation_id)).toMatchObject({ medicalStatusOnFile: 'no_record' });

    const decided = await recommendations.decideOnRecommendation({
      organizationId: ORG_ID,
      athleteId: 'ATH-MS-NONE',
      recommendationId: created.recommendation_id,
      decision: 'accepted',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    });
    expect(decided?.status).toBe('accepted');
    expect(await auditAfter('recommendation', created.recommendation_id)).toMatchObject({
      status: 'accepted',
      medicalStatusOnFile: 'no_record',
    });
  });

  test('cleared with no end date is recorded as cleared', async () => {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, 'ATH-MS-CLEARED', 'ATH-MS-CLEARED', '2012-03-04', 'fly', 'active', 'contact', true, $2, now(), now())`,
      [ORG_ID, COACH_ID],
    );
    await db.query(
      `insert into pilot.shadow_medical_administrative_status (organization_id, athlete_id, status, set_by_account_id, set_by_role)
       values ($1, 'ATH-MS-CLEARED', 'cleared', $2, 'coach')`,
      [ORG_ID, COACH_ID],
    );
    const row = await decisions.recordDecision({
      organizationId: ORG_ID,
      athleteId: 'ATH-MS-CLEARED',
      decisionText: 'Full session.',
      expectedOutcome: 'Normal load.',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    });
    const [listed] = await decisions.listDecisions(ORG_ID, 'ATH-MS-CLEARED');
    expect(listed).toMatchObject({ decision_id: row.decision_id, medical_status_on_file: 'cleared', medical_status_expires_at: null });
  });

  test('a clearance in force when the decision was recorded still reads as cleared after it lapses', async () => {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, 'ATH-MS-LATER', 'ATH-MS-LATER', '2012-03-04', 'fly', 'active', 'contact', true, $2, now(), now())`,
      [ORG_ID, COACH_ID],
    );
    const status = await db.queryOne<{ status_id: string }>(
      `insert into pilot.shadow_medical_administrative_status
         (organization_id, athlete_id, status, set_by_account_id, set_by_role, effective_at, expires_at)
       values ($1, 'ATH-MS-LATER', 'cleared', $2, 'coach', now() - interval '20 days', now() + interval '1 day')
       returning status_id`,
      [ORG_ID, COACH_ID],
    );
    const row = await decisions.recordDecision({
      organizationId: ORG_ID,
      athleteId: 'ATH-MS-LATER',
      decisionText: 'Two rounds technical.',
      expectedOutcome: 'Holds form.',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    });
    expect(row.medical_status_snapshot_id).toBe(status?.status_id);
    // The clearance then runs out: as if the decision was made 3 days ago and
    // the clearance ended 1 day ago.
    await db.query(`update pilot.shadow_decisions set decided_at = now() - interval '3 days' where decision_id = $1`, [row.decision_id]);
    await db.query(
      `update pilot.shadow_medical_administrative_status set expires_at = now() - interval '1 day' where status_id = $1`,
      [status?.status_id],
    );

    const [listed] = await decisions.listDecisions(ORG_ID, 'ATH-MS-LATER');
    expect(listed).toMatchObject({ decision_id: row.decision_id, medical_status_on_file: 'cleared' });
  });

  test("another gym's status row for a same-id athlete is never this decision's", async () => {
    // ATHLETE_ID also exists in OTHER_ORG_ID (fixtures above). Give that gym a
    // 'not_cleared' row; this gym's decision must carry this gym's 'cleared'.
    await db.query(
      `insert into pilot.shadow_medical_administrative_status (organization_id, athlete_id, status, set_by_account_id, set_by_role, effective_at)
       values ($1, $2, 'not_cleared', $3, 'coach', now() + interval '1 minute')`,
      [OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID],
    );
    const row = await decisions.recordDecision({
      organizationId: ORG_ID,
      athleteId: ATHLETE_ID,
      decisionText: 'Pad work.',
      expectedOutcome: 'Clean form.',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    });
    expect(await auditAfter('decision', row.decision_id)).toMatchObject({ medicalStatusOnFile: 'cleared' });
    const listed = (await decisions.listDecisions(ORG_ID, ATHLETE_ID)).find((d) => d.decision_id === row.decision_id);
    expect(listed?.medical_status_on_file).toBe('cleared');
  });

  // Control: something on this path still refuses, so the cases above cannot
  // pass by nothing ever refusing.
  test('citing a lapsed recommendation is still refused, and nothing is written', async () => {
    const lapsed = await db.queryOne<{ recommendation_id: string }>(
      `insert into pilot.shadow_recommendations
         (organization_id, athlete_id, recommendation_text, expected_outcome, status, created_by_account_id, expires_at)
       values ($1, 'ATH-MS-PENDING', 'Old idea', 'n/a', 'expired', $2, now() - interval '1 day')
       returning recommendation_id`,
      [ORG_ID, COACH_ID],
    );
    const before = await count('shadow_decisions');

    await expect(decisions.recordDecision({
      organizationId: ORG_ID,
      athleteId: 'ATH-MS-PENDING',
      recommendationId: lapsed?.recommendation_id,
      decisionText: 'Act on the old idea.',
      expectedOutcome: 'n/a',
      decidedByAccountId: COACH_ID,
      decidedByRole: 'coach',
    })).rejects.toBeInstanceOf(decisions.RecommendationNotActionableError);
    expect(await count('shadow_decisions')).toBe(before);
  });
});

// ALGO-IMPROVE slice 13b: accepting an option writes a recommendation, its decision and the coach's decision record in
// one transaction (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2). So each of the three runs on a client it is given.
describe('the three writers on one client: written together or not at all', () => {
  const TX_ATHLETE = 'ATH-TX-1';
  let recommendations: typeof import('./shadowRecommendations');
  type Tx = Parameters<Parameters<typeof db.withTransaction>[0]>[0];

  beforeAll(async () => {
    recommendations = await import('./shadowRecommendations');
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $2, '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [ORG_ID, TX_ATHLETE, COACH_ID],
    );
  });

  const create = (tx?: Tx, sourceFormulaResultId?: string) => recommendations.createProvisionalRecommendation({
    organizationId: ORG_ID,
    athleteId: TX_ATHLETE,
    sourceFormulaResultId,
    recommendationText: 'Work on the guard.',
    expectedOutcome: 'Better readings on the guard.',
    createdByAccountId: COACH_ID,
    createdByRole: 'coach',
  }, tx);
  const accept = (recommendationId: string, tx?: Tx) => recommendations.decideOnRecommendation({
    organizationId: ORG_ID,
    athleteId: TX_ATHLETE,
    recommendationId,
    decision: 'accepted',
    decidedByAccountId: COACH_ID,
    decidedByRole: 'coach',
  }, tx);
  const record = (recommendationId: string, tx?: Tx) => decisions.recordDecision({
    organizationId: ORG_ID,
    athleteId: TX_ATHLETE,
    recommendationId,
    decisionText: 'Work on the guard.',
    expectedOutcome: 'Better readings on the guard.',
    decidedByAccountId: COACH_ID,
    decidedByRole: 'coach',
  }, tx);

  /** What another connection sees: this athlete's recommendations and decisions, and every audit entry in the gym. */
  const stored = () => db.queryOne<{ recommendations: number; decisions: number; audits: number }>(
    `select (select count(*)::int from pilot.shadow_recommendations where organization_id = $1 and athlete_id = $2) as recommendations,
            (select count(*)::int from pilot.shadow_decisions where organization_id = $1 and athlete_id = $2) as decisions,
            (select count(*)::int from pilot.shadow_audit_entries where organization_id = $1) as audits`,
    [ORG_ID, TX_ATHLETE],
  );
  const auditsOf = async (entityId: string) => (await db.query<{ action: string; after_state: Record<string, unknown> }>(
    'select action, after_state from pilot.shadow_audit_entries where organization_id = $1 and entity_id = $2 order by action',
    [ORG_ID, entityId],
  ));

  test('rolled back, nothing of the three is left, and no other connection saw any of it', async () => {
    const before = await stored();
    await expect(db.withTransaction(async (tx) => {
      const created = await create(tx);
      expect(await stored()).toEqual(before);
      expect((await accept(created.recommendation_id, tx))?.status).toBe('accepted');
      expect(await stored()).toEqual(before);
      expect((await record(created.recommendation_id, tx)).recommendation_id).toBe(created.recommendation_id);
      expect(await stored()).toEqual(before);
      throw new Error('the caller gives up');
    })).rejects.toThrow('the caller gives up');
    expect(await stored()).toEqual(before);
  });

  test('committed, all of the three are there, each with its audit entry', async () => {
    const before = await stored();
    const { recommendationId, decisionId } = await db.withTransaction(async (tx) => {
      const created = await create(tx);
      await accept(created.recommendation_id, tx);
      const decision = await record(created.recommendation_id, tx);
      return { recommendationId: created.recommendation_id, decisionId: decision.decision_id };
    });
    expect(await stored()).toEqual({
      recommendations: before!.recommendations + 1, decisions: before!.decisions + 1, audits: before!.audits + 3,
    });
    expect((await auditsOf(recommendationId)).map((row) => row.action)).toEqual(['created_provisional', 'decided_accepted']);
    expect((await auditsOf(decisionId)).map((row) => row.action)).toEqual(['recorded']);
  });

  test('a refusal in the third leaves nothing of the first two', async () => {
    const before = await stored();
    await expect(db.withTransaction(async (tx) => {
      const created = await create(tx);
      await accept(created.recommendation_id, tx);
      return record(otherAthleteRecommendationId, tx);
    })).rejects.toBeInstanceOf(decisions.RecommendationNotActionableError);
    expect(await stored()).toEqual(before);
  });

  test('a cited result is looked up on the same client, so one written earlier in the transaction is found', async () => {
    const created = await db.withTransaction(async (tx) => {
      await tx.query(
        `insert into pilot.shadow_formula_results
           (result_id, calculation_key, formula_id, formula_version, output_key, policy_version,
            parameters, organization_id, athlete_id, context_id, numeric_value, unit, computed_at,
            input_observation_ids, provenance, validation_state, hard_blocks, warnings,
            confidence, completeness, worst_source_quality, unavailable_reason, human_review_required)
         values ($1, $1, 'MVP-03', '1.0.0', 'accuracy', 'policy-1', '{}'::jsonb, $2, $3, 'ctx-1', 45, 'percent', now(),
                 array['obs-1'], '[]'::jsonb, 'valid', '{}', '{}', 'MODERATE', 1, 'moderate', null, false)`,
        ['result-in-tx', ORG_ID, TX_ATHLETE],
      );
      return create(tx, 'result-in-tx');
    });
    expect(created.source_formula_result_id).toBe('result-in-tx');
  });

  test('a second accept answers null, writes nothing and leaves the caller\'s transaction open', async () => {
    const before = await stored();
    const recommendationId = await db.withTransaction(async (tx) => {
      const created = await create(tx);
      await accept(created.recommendation_id, tx);
      expect(await accept(created.recommendation_id, tx)).toBeNull();
      expect(await stored()).toEqual(before);
      await record(created.recommendation_id, tx);
      return created.recommendation_id;
    });
    expect(await stored()).toEqual({
      recommendations: before!.recommendations + 1, decisions: before!.decisions + 1, audits: before!.audits + 3,
    });
    expect((await auditsOf(recommendationId)).map((row) => row.action)).toEqual(['created_provisional', 'decided_accepted']);
  });

  test('each reads the medical status on the same client, so one written earlier in the transaction is on the record', async () => {
    const { statusId, recommendationId, decision } = await db.withTransaction(async (tx) => {
      const status = await tx.query<{ status_id: string }>(
        `insert into pilot.shadow_medical_administrative_status (organization_id, athlete_id, status, set_by_account_id, set_by_role)
         values ($1, $2, 'restricted', $3, 'coach') returning status_id`,
        [ORG_ID, TX_ATHLETE, COACH_ID],
      );
      const created = await create(tx);
      await accept(created.recommendation_id, tx);
      return { statusId: status.rows[0].status_id, recommendationId: created.recommendation_id, decision: await record(created.recommendation_id, tx) };
    });
    const onFile = { medicalStatusOnFile: 'restricted', medicalStatusId: statusId };
    expect(decision.medical_status_snapshot_id).toBe(statusId);
    const audits = [...await auditsOf(recommendationId), ...await auditsOf(decision.decision_id)];
    expect(audits.map((row) => [row.action, row.after_state])).toEqual([
      ['created_provisional', expect.objectContaining(onFile)],
      ['decided_accepted', expect.objectContaining(onFile)],
      ['recorded', expect.objectContaining(onFile)],
    ]);
  });
});
