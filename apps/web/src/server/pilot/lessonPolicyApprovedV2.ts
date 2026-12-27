import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import type { ApprovedLessonPolicySet } from './lessonPolicyConverter';

// The v2 behaviour-lesson policy set (OD-2026-12-27-006, an AI call under
// OD-2026-12-20-003, not the owner's words): the approved v1 lesson bar,
// unchanged, plus the six engine fields that bar does not state itself. Evidence
// and limits: docs/current/SHADOW_LESSON_BAR_V2.md.
//
// For behaviour lessons only. Rule 7's energy gap outcomes have their own bar,
// 0.96/0.9 (OD-2026-12-23-001, gapOutcomeVerdictApprovedV2.ts).
//
// NOTHING HERE IS IN FORCE until an organization admin ratifies it in the app.
// Before the values may judge a lesson, everything that decision leaves to the
// evaluator must be built (SHADOW_LESSON_BAR_V2.md section 9 lists it). Nothing
// in the app calls the lesson engine yet.

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as object)) deepFreeze(inner);
  }
  return value;
}

export const APPROVED_LESSON_POLICY_V2: ApprovedLessonPolicySet = deepFreeze({
  bar: APPROVED_ATHLETE_LESSON_V1,
  engineFields: {
    // Untrained settings. Derived from P3's default of 2 settings (learningPolicyApprovedV1.ts): the trained one plus
    // one more. A policy choice made by that call; the owner's 2026-10-18 approval does not name this field.
    minimumTransferContexts: 1,
    retentionWindowDays: 1, // the v1 bar's delayedProbe.minimumHours, 24
    minimumRetentionObservations: 1, // the v1 bar's labels: likely_worked and worked_replicated ask for a delayed probe
    acceptedMatchStates: ['match'], // the strictest choice
    // The pre-registered selection, confirmed once on the hold-out (research/sim/results/lesson_bar_v2/).
    minimumNonoverlap: 0.96, // NAP floor
    maximumBaselineTrend: 0.2, // |Kendall tau| ceiling
  },
});
