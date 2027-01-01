/**
 * Reads one execution from the intervention ledger into the lesson engine's
 * input shape (build item 11). Organization-scoped and read-only: one select,
 * no writes. The mapping itself is pure and lives in `patterns/fromLedger.ts`,
 * and the review's match state in `lessonPolicyConverter.ts`. The standing
 * review comes from the existing reader's selection (`getActiveReview`), joined
 * in the same statement. The lesson evaluator reads each of an athlete's lessons
 * through it (lessonEvaluator.ts), inside its own transaction.
 */

import { queryOne } from './db';
import { lessonOutcomeFromReview } from './lessonPolicyConverter';
import {
  isoOrNull,
  ledgerTime,
  lessonInputsFromLedger,
  type LedgerExecutionFacts,
  type LedgerLessonInputs,
} from './patterns/fromLedger';
import type { LessonOutcomeReview } from './patterns/lessons';
import type {
  InterventionAdherence,
  InterventionHypothesisResult,
  InterventionPerformanceResult,
} from './patterns/types';

interface LedgerExecutionRow {
  organization_id: string;
  execution_id: string;
  athlete_id: string;
  decision_id: string | null;
  protocol_id: string;
  protocol_title: string | null;
  protocol_behaviour_key: string | null;
  trained_task_context_key: string | null;
  actual_start: Date | string | null;
  actual_end: Date | string | null;
  status: string;
  adherence: InterventionAdherence;
  review_organization_id: string | null;
  review_id: string | null;
  review_execution_id: string | null;
  hypothesis_result: InterventionHypothesisResult | null;
  performance_result: InterventionPerformanceResult | null;
  reviewed_by_account_id: string | null;
  reviewed_at: Date | string | null;
}

/** The ledger's inputs, with the standing review also as the engine's outcome; null when there is no review. */
export interface LessonLedgerInputs extends LedgerLessonInputs {
  readonly outcome: LessonOutcomeReview | null;
}

/**
 * Null when the organization holds no such execution. One statement, so the
 * execution and its standing review come from the same snapshot (ChatGPT
 * review F2 on #2919): a review written between two reads cannot be paired
 * with the execution as it stood before it. The review join keeps
 * getActiveReview's selection (status 'active', same organization).
 */
export async function readLessonLedgerInputs(
  organizationId: string,
  executionId: string,
): Promise<LessonLedgerInputs | null> {
  const row = await queryOne<LedgerExecutionRow>(
    `select e.organization_id, e.execution_id, e.athlete_id, e.decision_id, e.protocol_id,
            p.title as protocol_title, p.behaviour_key as protocol_behaviour_key,
            e.trained_task_context_key, e.actual_start, e.actual_end, e.status, e.adherence,
            r.organization_id as review_organization_id, r.review_id,
            r.execution_id as review_execution_id, r.hypothesis_result, r.performance_result,
            r.reviewed_by_account_id, r.reviewed_at
       from pilot.intervention_executions e
       left join pilot.intervention_protocols p
         on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
       left join pilot.intervention_outcome_reviews r
         on r.organization_id = e.organization_id and r.execution_id = e.execution_id
        and r.status = 'active'
      where e.organization_id = $1 and e.execution_id = $2`,
    [organizationId, executionId],
  );
  if (!row) return null;

  const execution: LedgerExecutionFacts = {
    organizationId: row.organization_id,
    executionId: row.execution_id,
    athleteId: row.athlete_id,
    decisionId: row.decision_id,
    protocolId: row.protocol_id,
    protocolTitle: row.protocol_title,
    protocolBehaviourKey: row.protocol_behaviour_key,
    trainedTaskContextKey: row.trained_task_context_key,
    actualStart: ledgerTime(row.actual_start),
    actualEnd: ledgerTime(row.actual_end),
    status: row.status,
    adherence: row.adherence,
  };
  const reviewedAt = isoOrNull(row.reviewed_at);
  const review = row.review_id && row.review_execution_id && row.review_organization_id
    && row.hypothesis_result && row.performance_result && row.reviewed_by_account_id && reviewedAt
    ? {
      organizationId: row.review_organization_id,
      reviewId: row.review_id,
      executionId: row.review_execution_id,
      hypothesisResult: row.hypothesis_result,
      performanceResult: row.performance_result,
      reviewedByAccountId: row.reviewed_by_account_id,
      reviewedAt,
    }
    : null;
  const inputs = lessonInputsFromLedger(execution, review);
  return Object.freeze({ ...inputs, outcome: inputs.review && lessonOutcomeFromReview(inputs.review) });
}
