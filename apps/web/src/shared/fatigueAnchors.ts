/**
 * The five words the athlete sees for "How tired do you feel?" (NUTRI-1 PR 2; the owner's "perceived
 * fatigue", D-PK74-4), in their own small file so the parent's read-only card (NUTRI-1 PR 11b) can show
 * a stored 1-5 with the athlete's own words without importing the check-in scales. The scales rule is
 * unchanged: no parent, board, formula or readiness file imports wellnessScales.ts
 * (nutriRecoveryCheckInGuard.test.ts). Higher is worse: 1 is "Not tired" and 5 is "Exhausted".
 */
export const FATIGUE_ANCHORS: readonly [string, string, string, string, string] = [
  'Not tired',
  'A little tired',
  'Tired',
  'Very tired',
  'Exhausted',
];
