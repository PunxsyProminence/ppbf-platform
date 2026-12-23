import type { GapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import type { Citation } from './learningPolicies';

// The v2 gap-outcome verdict bar: D2 of OD-2026-12-20-004, decided as
// OD-2026-12-23-001 (an AI call under OD-2026-12-20-003: two independent
// reviewers agreed, "D2 RATIFY 0.96/0.9" and "CHATGPT D2 RATIFY 0.96/0.9").
//
// 0.96 is the ratifiers' conservative choice, ONE STEP STRICTER than the
// pre-registered pick 0.94 (item 8b, selection.json); 0.96's hold-out numbers
// were informational under the pre-registration, not a confirmation.
//
// SCOPE IS PART OF THE BAR and gapOutcomeVerdictPolicy.ts enforces it: Rule 7
// (load_up_wellness_down) gap outcomes on energy only, better = increase, whole
// numbers 1-5, baseline exclude_trigger, exactly 5 before and 5 after. NOT for
// behaviour lessons, other rules, measures, scales or phase lengths. The
// plain-series pair 0.88/0.2 (item 8b Decision 2) is NOT approved by this, and
// neither is any of the lesson engine's other unresolved fields.
//
// NOTHING HERE IS IN FORCE until an organization admin ratifies it in the app.
//
// FROZEN WHERE DECLARED (ChatGPT review round 2 F1, #2983): every value below
// is deeply frozen as this module loads, before any other module can see it.

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as object)) deepFreeze(inner);
  }
  return value;
}

export const APPROVED_GAP_OUTCOME_VERDICT_V2: GapOutcomeVerdictBar = deepFreeze({
  version: 'gap-outcome-verdict-v2-2026-12-23',
  verdictTest: 'ruling_c',
  scope: {
    use: 'gap_outcome',
    rule: 'load_up_wellness_down',
    measure: 'energy',
    better: 'increase',
    scale: { minimum: 1, maximum: 5, wholeNumbers: true },
    baselineVariant: 'exclude_trigger',
    baselinePoints: 5, // D2: the approved v1 lesson bar's 5 before...
    afterPoints: 5, // ...and 5 after (D8: points, not weeks)
  },
  mannWhitneyNap: {
    minimumNonoverlap: 0.96, // NAP floor, inclusive: at 5 v 5, U >= 24 of 25
    maximumBaselineTrend: 0.9, // |Kendall tau| ceiling: above it the baseline cannot serve
    significanceLevel: 0.05, // D2: the approved v1 alpha, one-sided
  },
  // Unchanged from APPROVED_ATHLETE_LESSON_V1 (W4, W6); the simulation's control rule.
  dualCriterion: { shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85 },
});

// The approval's instant (OD-2026-12-23-001), evidenced and conservative: App
// Overwatch's status log (Documents/PPBF-overwatch/STATUS.md) records "D2
// DECIDED (two AI reviewers agree, OD-2026-12-20-003)" at 2026-12-23T18:53Z,
// after both reviews: reviews/d2-v2-bar-claude-review.md (2026-12-23) and
// reviews/d2-v2-bar-chatgpt-review.md ("2026-12-23 ~18:50Z"), in that folder.
// No ratification dated before it is accepted.
export const APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT = '2026-12-23T18:53:00.000Z';

const ITEM_8B = 'research/sim/results/item8b/';

export const APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS: readonly Citation[] = deepFreeze([
  {
    source: 'OD-2026-12-23-001, docs/current/OWNER_DECISIONS.md: D2 of OD-2026-12-20-004, made under OD-2026-12-20-003; verdict test C is ruling C, OD-2026-12-20-001',
    note: 'Ratified at 0.96, one step stricter than the pre-registered pick 0.94; 0.96\'s hold-out numbers were informational under the pre-registration. '
      + 'Not for behaviour lessons, other rules, measures, scales or phase lengths; the plain-series 0.88/0.2 is not ratified.',
  },
  {
    source: `PPBF item 8b simulation, PR #2972 (merge 4e3bd6a9d0388cdd26fd8057a7cffcb2040c1e85), ${ITEM_8B}`,
    note: 'PREREGISTRATION_8b.md committed in cd4d81177337dd9f664b6094c1c2610fdf840291 before any run; selection.json committed in '
      + '2dc3115793a3b9a34886defb05b7adc6a20aeb58 before the hold-out; holdout.json (holdout-8b, run once) in '
      + '99f554d7e27c9ef86ffbf4b2b65755748c89b65f; exploration_rtm.json; report_8b.md. Seeds: exploration 2026122201, holdout-8b 2026122203.',
  },
  {
    source: 'Two independent reviews, 2026-12-23: Claude, "D2 RATIFY 0.96/0.9"; ChatGPT, "CHATGPT D2 RATIFY 0.96/0.9" (chat 6b2c15fe-76c0-83ea-b2e0-dc62c6555af7)',
    note: 'At 0.96/0.9: hold-out worst null cell 3.58% (95% Wilson upper 3.96%), exploration 3.73% (4.12%); 1 SD power about 7.9%. '
      + 'Envelope simulated: 3 readings a week, AR(1) phi 0-0.6, trend 0-0.05 latent SD per reading, delivery lag 0-6 readings, '
      + 'load gate open every week or 25% of weeks, 1 scale point per latent SD. Recheck on real check-in data, or any change to Rule 7, '
      + 'the 1-5 scale, the simulation twins or the dual-criterion rule.',
  },
  {
    source: 'Parker, R. I., & Vannest, K. J. (2009). An improved effect size for single-case research: Nonoverlap of all pairs. Behavior Therapy, 40(4), 357-367.',
    note: 'NAP, the floor\'s statistic (= Mann-Whitney U / mn)',
  },
  {
    source: 'Mann, H. B., & Whitney, D. R. (1947). Annals of Mathematical Statistics, 18(1), 50-60; Hothorn, T., Hornik, K., van de Wiel, M. A., & Zeileis, A. (2008). Journal of Statistical Software, 28(8).',
    note: 'The exact conditional (permutation) test with ties that the app uses',
  },
  {
    source: 'What Works Clearinghouse (2022). Procedures and Standards Handbook, Version 5.0, Chapter VI. IES/NCEE.',
    note: 'Baseline trend and phase length; one AB comparison is never WWC-standard evidence by itself',
  },
  {
    source: 'Fisher, W. W., Kelley, M. E., & Lomas, J. E. (2003). Visual aids and structured criteria for improving visual inspection and interpretation of single-case designs. Journal of Applied Behavior Analysis, 36(3), 387-406.',
    note: 'The conservative dual criterion, as in the v1 lesson bar',
  },
]);
