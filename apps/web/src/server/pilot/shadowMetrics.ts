import type { PoolClient } from 'pg';

import { BOARD_MINIMUM_COHORT_SIZE, type BoardCountMetric } from './boardSummary';
import { query, queryOne } from './db';

export type RecommendationVerificationState = 'unverified' | 'durable_client' | 'human_reviewed';

export interface RecommendationEffectivenessInput {
  organizationId: string;
  userId: string;
  // What kind of recommendation this outcome grades (e.g. the session type
  // that produced it). This used to be the ACTOR ROLE, silently written into
  // the NOT NULL recommendation_type column -- any future query grouping by
  // recommendation type would have bucketed by coach/athlete instead.
  recommendationType: string;
  feedbackId?: number | null;
  recommendationId?: string;
  outcome: 'improved' | 'neutral' | 'degraded' | 'unknown';
  effectivenessScore?: number | null;
  verificationState: RecommendationVerificationState;
  humanReviewRequired: boolean;
}

export interface GrowthMetrics {
  period: string;
  totalInteractions: number;
  avgSatisfaction: number | null;
  avgEffectiveness: number | null;
  // Renamed from recommendationsMade: the count is COUNT(*) of human-reviewed
  // effectiveness rows -- reviewed outcomes -- and was rendered as
  // "Recommendations", implying SHADOW's output volume when it is the review
  // throughput. Since SHADOW-1 17F-F5 it also counts each decision a coach
  // evaluated (recommendation_type 'coach_decision', one row per decision,
  // shadowDecisionOutcomes.ts); avgEffectiveness averages their scores too.
  // Only rows with a score count (SHADOW-1 Q2 A): a 'confounded' evaluation
  // is kept as an unscored row but reaches no figure. Every chat row has a
  // score, so chat counts are unchanged.
  reviewedOutcomes: number;
  researchRequirementsCreated: number;
  researchRequirementsClosed: number;
  // Renamed from newLibraryPatterns: the count is rows added to
  // shadow_library_sources -- new sources on the Library shelf -- and was
  // rendered as "New Patterns", which nothing here detects.
  newLibrarySources: number;
  filterRate: number | null;
  // Renamed from positiveOutcomeRate: the numerator is human-reviewed rows
  // whose outcome is 'improved', and 'improved' is what a reviewed thumbs-up
  // is stored as (shadowLearningLoop.ts outcomeToCategory; followed_advice
  // maps there too, but nothing sends it). It is the share of reviewed
  // answers people rated helpful, not a measured improvement in anyone. A
  // coach decision whose outcome matched what was expected is stored as
  // 'improved' too (17F-F5), so it counts here with the answers.
  reviewedHelpfulRate: number | null;
  unavailableReasons: Record<string, string>;
}

export async function recordRecommendationEffectiveness(
  data: RecommendationEffectivenessInput,
  // A transaction the caller holds: the learning loop writes a client
  // signal's row under the feedback row's lock, with its flag and log.
  transaction?: PoolClient,
): Promise<void> {
  const outcomeToScore: Record<RecommendationEffectivenessInput['outcome'], number | null> = {
    improved: 1,
    neutral: 0.5,
    degraded: 0,
    unknown: null,
  };
  const score = data.effectivenessScore ?? outcomeToScore[data.outcome];
  if (score != null && (!Number.isFinite(score) || score < 0 || score > 1)) {
    throw new Error('Effectiveness score must be between 0 and 1');
  }

  await queryOn(
    transaction,
    `INSERT INTO pilot.shadow_recommendation_effectiveness
       (organization_id, account_id, feedback_id, recommendation_id,
        recommendation_type, outcome, effectiveness_score,
        verification_state, human_review_required, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
     ON CONFLICT (feedback_id)
     DO UPDATE SET
       outcome = CASE
         WHEN pilot.shadow_recommendation_effectiveness.verification_state = 'human_reviewed'
          AND EXCLUDED.verification_state <> 'human_reviewed'
         THEN pilot.shadow_recommendation_effectiveness.outcome
         ELSE EXCLUDED.outcome
       END,
       effectiveness_score = CASE
         WHEN pilot.shadow_recommendation_effectiveness.verification_state = 'human_reviewed'
          AND EXCLUDED.verification_state <> 'human_reviewed'
         THEN pilot.shadow_recommendation_effectiveness.effectiveness_score
         ELSE EXCLUDED.effectiveness_score
       END,
       verification_state = CASE
         WHEN pilot.shadow_recommendation_effectiveness.verification_state = 'human_reviewed'
         THEN 'human_reviewed'
         ELSE EXCLUDED.verification_state
       END,
       human_review_required = CASE
         WHEN pilot.shadow_recommendation_effectiveness.verification_state = 'human_reviewed'
         THEN pilot.shadow_recommendation_effectiveness.human_review_required
         ELSE EXCLUDED.human_review_required
       END,
       -- Every read of this table windows human_reviewed rows on created_at,
       -- but created_at was stamped at FEEDBACK time and never refreshed --
       -- so approving feedback older than the dashboard window silently
       -- excluded it from every counter, in this window and all later ones.
       -- The reviewed outcome materially comes into existence at approval,
       -- so the row is restamped the first time it reaches human_reviewed.
       created_at = CASE
         WHEN pilot.shadow_recommendation_effectiveness.verification_state <> 'human_reviewed'
          AND EXCLUDED.verification_state = 'human_reviewed'
         THEN NOW()
         ELSE pilot.shadow_recommendation_effectiveness.created_at
       END`,
    [
      data.organizationId,
      data.userId,
      data.feedbackId ?? null,
      data.recommendationId || null,
      data.recommendationType,
      data.outcome,
      score,
      data.verificationState,
      data.humanReviewRequired,
    ],
  );
}

function queryOn(transaction: PoolClient | undefined, text: string, params: unknown[]): Promise<unknown> {
  return transaction ? transaction.query(text, params) : query(text, params);
}

export async function getGrowthMetrics(
  organizationId: string,
  days = 30,
): Promise<GrowthMetrics> {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));

  const row = await queryOne<{
    total_interactions: string;
    filtered_interactions: string;
    avg_satisfaction: string | null;
    avg_effectiveness: string | null;
    reviewed_helpful: string;
    reviewed_outcomes: string;
    research_created: string;
    research_closed: string;
    new_library_sources: string;
  }>(
    `SELECT
       COUNT(*) AS total_interactions,
       COUNT(*) FILTER (WHERE was_filtered) AS filtered_interactions,
       (SELECT AVG(rating)
        FROM pilot.shadow_feedback
        WHERE organization_id = $1
          AND verification_state IN ('durable_client', 'human_reviewed')
          AND correlation_type = 'shadow_message'
          AND correlation_id IS NOT NULL
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS avg_satisfaction,
       (SELECT AVG(effectiveness_score)
        FROM pilot.shadow_recommendation_effectiveness
        WHERE organization_id = $1
          AND verification_state = 'human_reviewed'
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS avg_effectiveness,
       (SELECT COUNT(*)
        FROM pilot.shadow_recommendation_effectiveness
        WHERE organization_id = $1
          AND verification_state = 'human_reviewed'
          AND outcome = 'improved'
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS reviewed_helpful,
       (SELECT COUNT(*)
        FROM pilot.shadow_recommendation_effectiveness
        WHERE organization_id = $1
          AND verification_state = 'human_reviewed'
          -- Scored rows only (SHADOW-1 Q2 A): a coach's confounded decision
          -- is kept as an unscored row but supports no conclusion, so it
          -- reaches no figure. Every chat row has a score.
          AND effectiveness_score IS NOT NULL
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS reviewed_outcomes,
       (SELECT COUNT(*)
        FROM pilot.shadow_research_requirements
        WHERE organization_id = $1
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS research_created,
       (SELECT COUNT(*)
        FROM pilot.shadow_research_requirements
        WHERE organization_id = $1
          AND status = 'resolved'
          AND resolved_at > NOW() - ($2 * INTERVAL '1 day')) AS research_closed,
       (SELECT COUNT(*)
        FROM pilot.shadow_library_sources
        WHERE organization_id = $1
          AND created_at > NOW() - ($2 * INTERVAL '1 day')) AS new_library_sources
     FROM pilot.shadow_chat_audit
     WHERE organization_id = $1
       AND created_at > NOW() - ($2 * INTERVAL '1 day')`,
    [organizationId, safeDays],
  );

  const totalInteractions = Number.parseInt(row?.total_interactions ?? '0', 10);
  const filteredInteractions = Number.parseInt(row?.filtered_interactions ?? '0', 10);
  const reviewedOutcomes = Number.parseInt(row?.reviewed_outcomes ?? '0', 10);
  const reviewedHelpful = Number.parseInt(row?.reviewed_helpful ?? '0', 10);
  const avgEffectiveness =
    row?.avg_effectiveness != null ? Number.parseFloat(row.avg_effectiveness) : null;
  const unavailableReasons: Record<string, string> = {};
  if (totalInteractions === 0) {
    unavailableReasons.filterRate = 'NO_CHAT_INTERACTIONS_IN_PERIOD';
  }
  if (avgEffectiveness == null) {
    unavailableReasons.avgEffectiveness = 'NO_HUMAN_REVIEWED_OUTCOMES_IN_PERIOD';
  }
  if (reviewedOutcomes === 0) {
    unavailableReasons.reviewedHelpfulRate = 'NO_HUMAN_REVIEWED_OUTCOMES_IN_PERIOD';
  }
  // avg_satisfaction is AVG(rating), and no shipped client sends a rating --
  // the feedback UI is thumbs only. Without this reason code the tile
  // rendered a bare em dash indefinitely with nothing saying why.
  if (row?.avg_satisfaction == null) {
    unavailableReasons.avgSatisfaction = 'RATING_INPUT_NOT_BUILT';
  }

  return {
    period: `Last ${safeDays} days`,
    totalInteractions,
    filterRate: totalInteractions > 0 ? filteredInteractions / totalInteractions : null,
    avgSatisfaction:
      row?.avg_satisfaction != null ? Number.parseFloat(row.avg_satisfaction) : null,
    avgEffectiveness,
    reviewedOutcomes,
    researchRequirementsCreated: Number.parseInt(row?.research_created ?? '0', 10),
    researchRequirementsClosed: Number.parseInt(row?.research_closed ?? '0', 10),
    newLibrarySources: Number.parseInt(row?.new_library_sources ?? '0', 10),
    reviewedHelpfulRate: reviewedOutcomes > 0 ? reviewedHelpful / reviewedOutcomes : null,
    unavailableReasons,
  };
}

/** The platform owner's "SHADOW Uses (30d)" figure: a count from the floor up, or suppressed. */
export type FlooredShadowUses =
  | { readonly status: 'available'; readonly count: number }
  | { readonly status: 'insufficient_data'; readonly count: null };

/**
 * SHADOW interactions as the platform owner may see them (lane W5-BUG, B4; App Overwatch Q1 A on #2269).
 *
 * getGrowthMetrics applies no floor of its own; the gym's own SHADOW pages read it whole. A
 * cross-gym reader gets this instead, suppressed on either of two rules:
 *   - the count itself is under the board's floor (BOARD_MINIMUM_COHORT_SIZE), so 0 to 4 never shows;
 *   - the gym's Active Athletes figure is suppressed. Shown beside a withheld athlete count, any
 *     interaction count describes the cohort the board just refused to describe -- the same rule
 *     omegaPlatformContext.ts renderInteractions holds for Omega.
 * The floor is boardSummary's own constant. The "on the floor now" count's module is kept for that
 * count alone (App Overwatch's answer A, 7206212516), so it is not imported or named here.
 */
export function flooredShadowUses(
  totalInteractions: number,
  activeAthletes: Pick<BoardCountMetric, 'status'>,
): FlooredShadowUses {
  if (activeAthletes.status === 'insufficient_data') return { status: 'insufficient_data', count: null };
  if (Number.isSafeInteger(totalInteractions) && totalInteractions >= BOARD_MINIMUM_COHORT_SIZE) {
    return { status: 'available', count: totalInteractions };
  }
  return { status: 'insufficient_data', count: null };
}
