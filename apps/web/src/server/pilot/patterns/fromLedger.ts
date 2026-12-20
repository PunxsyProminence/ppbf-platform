/**
 * The intervention ledger, read into the lesson engine's input shape (build
 * item 11, SHADOW algorithm-lane reconciliation 2026-12-20). Pure: rows in,
 * inputs out. The database read is `lessonLedgerInputs.ts`.
 *
 * What it maps, field for field (pilot.intervention_executions, with the
 * protocol's behaviour_key and the execution's trained_task_context_key -- the
 * two columns the learning-loop migration added for exactly this, both
 * optional and never backfilled):
 *
 *   interventionId        <- execution_id
 *   organizationId        <- organization_id
 *   athleteId             <- athlete_id
 *   behaviourKey          <- intervention_protocols.behaviour_key
 *   decisionId            <- decision_id
 *   startedAt             <- actual_start (never planned_start: a plan is not a start)
 *   endedAt               <- actual_end
 *   trainedTaskContextKey <- trained_task_context_key
 *   description           <- protocol title, else protocol id
 *   adherence             <- adherence, as recorded
 *
 * What it does NOT do: say how an outcome matched. The engine's
 * `InterventionOutcomeReview.matchState` has no column in the ledger, and
 * turning the coach's hypothesis and performance answers into one would be a
 * new mapping. That belongs to the lesson-bar converter (build item 12), so
 * the coach's review is handed on as read, and no match state is produced.
 *
 * When a field the engine needs is missing, the intervention is null and the
 * gaps say why. It never guesses, and never fills one from another field.
 */

import type {
  InterventionAdherence,
  InterventionHypothesisResult,
  InterventionPerformanceResult,
  PatternIntervention,
} from './types';

/** One execution as the ledger holds it, with the two lesson keys. */
export interface LedgerExecutionFacts {
  readonly organizationId: string;
  readonly executionId: string;
  readonly athleteId: string;
  readonly decisionId: string | null;
  readonly protocolId: string;
  readonly protocolTitle: string | null;
  readonly protocolBehaviourKey: string | null;
  readonly trainedTaskContextKey: string | null;
  readonly actualStart: string | null;
  readonly actualEnd: string | null;
  readonly status: string;
  readonly adherence: InterventionAdherence;
}

/** The standing outcome review, as the coach wrote it. */
export interface LedgerReviewFacts {
  readonly organizationId: string;
  readonly reviewId: string;
  readonly executionId: string;
  readonly hypothesisResult: InterventionHypothesisResult;
  readonly performanceResult: InterventionPerformanceResult;
  readonly reviewedByAccountId: string;
  readonly reviewedAt: string;
}

export type LedgerGap =
  | 'EXECUTION_SUPERSEDED'
  | 'NO_BEHAVIOUR_KEY'
  | 'NO_TRAINED_TASK_CONTEXT'
  | 'NO_ACTUAL_START'
  | 'UNREADABLE_ACTUAL_END';

export interface LedgerLessonInputs {
  /** Null whenever any gap is listed. */
  readonly intervention: PatternIntervention | null;
  readonly gaps: readonly LedgerGap[];
  /** The standing review for this execution, as read; null if none. */
  readonly review: LedgerReviewFacts | null;
}

const present = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/**
 * A database timestamp as an ISO string, or null (ChatGPT review F1 on #2919).
 * node-postgres returns timestamptz columns as Date objects (db.ts changes
 * only the DATE parser), so the boundary normalizes: a Date or a readable
 * string becomes ISO; null stays null; anything unreadable becomes null, so it
 * is reported as missing rather than passed on.
 */
export function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * A database time for the mapper: ISO when readable, null only when the
 * column was null, and otherwise the raw value as text (ChatGPT review F4 on
 * #2919). An unreadable end -- Postgres allows 'infinity' -- must not look
 * like "still running", or the engine would read retention from the start.
 * The mapper turns raw text into a named gap.
 */
export function ledgerTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return isoOrNull(value) ?? String(value);
}

export function lessonInputsFromLedger(
  execution: LedgerExecutionFacts,
  review: LedgerReviewFacts | null,
): LedgerLessonInputs {
  const gaps: LedgerGap[] = [];
  if (execution.status === 'superseded') gaps.push('EXECUTION_SUPERSEDED');
  if (!present(execution.protocolBehaviourKey)) gaps.push('NO_BEHAVIOUR_KEY');
  if (!present(execution.trainedTaskContextKey)) gaps.push('NO_TRAINED_TASK_CONTEXT');
  if (!present(execution.actualStart) || !Number.isFinite(Date.parse(execution.actualStart))) gaps.push('NO_ACTUAL_START');
  if (execution.actualEnd !== null && !Number.isFinite(Date.parse(execution.actualEnd))) gaps.push('UNREADABLE_ACTUAL_END');

  // A review of another execution, or of another organization's execution
  // with the same id, is not this one's.
  const ownReview = review
    && review.executionId === execution.executionId
    && review.organizationId === execution.organizationId
    ? review
    : null;

  if (gaps.length > 0) {
    return Object.freeze({ intervention: null, gaps: Object.freeze(gaps), review: ownReview });
  }

  const intervention: PatternIntervention = Object.freeze({
    interventionId: execution.executionId,
    organizationId: execution.organizationId,
    athleteId: execution.athleteId,
    behaviourKey: execution.protocolBehaviourKey as string,
    decisionId: execution.decisionId,
    startedAt: execution.actualStart as string,
    endedAt: execution.actualEnd,
    trainedTaskContextKey: execution.trainedTaskContextKey as string,
    description: present(execution.protocolTitle) ? execution.protocolTitle : execution.protocolId,
    adherence: execution.adherence,
  });
  return Object.freeze({ intervention, gaps: Object.freeze([] as LedgerGap[]), review: ownReview });
}
