/**
 * Reads one execution from the intervention ledger into the lesson engine's
 * input shape (build item 11). Organization-scoped and read-only: two selects,
 * no writes, nothing called that writes. The mapping itself is pure and lives
 * in `patterns/fromLedger.ts`; the standing review comes from the existing
 * reader `getActiveReview`. Nothing calls this yet.
 */

import { queryOne } from './db';
import { getActiveReview } from './interventionEvidence';
import {
  lessonInputsFromLedger,
  type LedgerExecutionFacts,
  type LedgerLessonInputs,
} from './patterns/fromLedger';
import type { InterventionAdherence } from './patterns/types';

interface LedgerExecutionRow {
  organization_id: string;
  execution_id: string;
  athlete_id: string;
  decision_id: string | null;
  protocol_id: string;
  protocol_title: string | null;
  protocol_behaviour_key: string | null;
  trained_task_context_key: string | null;
  actual_start: string | null;
  actual_end: string | null;
  status: string;
  adherence: InterventionAdherence;
}

/** Null when the organization holds no such execution. */
export async function readLessonLedgerInputs(
  organizationId: string,
  executionId: string,
): Promise<LedgerLessonInputs | null> {
  const row = await queryOne<LedgerExecutionRow>(
    `select e.organization_id, e.execution_id, e.athlete_id, e.decision_id, e.protocol_id,
            p.title as protocol_title, p.behaviour_key as protocol_behaviour_key,
            e.trained_task_context_key, e.actual_start, e.actual_end, e.status, e.adherence
       from pilot.intervention_executions e
       left join pilot.intervention_protocols p
         on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
      where e.organization_id = $1 and e.execution_id = $2`,
    [organizationId, executionId],
  );
  if (!row) return null;

  const review = await getActiveReview(organizationId, executionId);
  const execution: LedgerExecutionFacts = {
    organizationId: row.organization_id,
    executionId: row.execution_id,
    athleteId: row.athlete_id,
    decisionId: row.decision_id,
    protocolId: row.protocol_id,
    protocolTitle: row.protocol_title,
    protocolBehaviourKey: row.protocol_behaviour_key,
    trainedTaskContextKey: row.trained_task_context_key,
    actualStart: row.actual_start,
    actualEnd: row.actual_end,
    status: row.status,
    adherence: row.adherence,
  };
  return lessonInputsFromLedger(
    execution,
    review
      ? {
        reviewId: review.review_id,
        executionId: review.execution_id,
        hypothesisResult: review.hypothesis_result,
        performanceResult: review.performance_result,
        reviewedByAccountId: review.reviewed_by_account_id,
        reviewedAt: review.reviewed_at,
      }
      : null,
  );
}
