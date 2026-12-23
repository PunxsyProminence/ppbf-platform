/**
 * The nutrition and recovery rule keys (NUTRI-2, docs/current/NUTRI2_PLAN.md section 4.3, PROPOSED). Pure.
 *
 * The settings tables (M2) check a rule key for SHAPE only, so a new rule needs no migration; THIS list is what the settings module accepts.
 * Adding a key is a code change here, reviewed with the rule that uses it. The keys name what is checked, never a diagnosis, and never the bare
 * word "energy" (the plan keeps the parent catalog's energy-type block working).
 *
 * WHAT A RULE NEEDS BEFORE IT CAN BE SWITCHED ON. Only what the plan's own words make plain, and nothing more:
 * - a rule that fires on "a coach-set number of days" or check-ins (the four intake rules and the sleep rule; "off until the coach sets the day count",
 *   plan 2.1 and 2.4) needs min_days;
 * - a rule whose band "comes only from a coach" (fatigue, soreness, the energy scale and session quality; "no source read gives one", plan 2.3) needs
 *   a threshold, because there is nothing else to compare against.
 * A day count can never exceed the window the rule looks at: the day-count rules read the last 7 days (plan 2.1, 2.2 and 2.4: "days in the last 7", the
 * 7-day average), so min_days above RULE_WINDOW_DAYS would give a rule that is switched on and can never fire, and "unknown is never shown as clear" (plan 2.2).
 * That is refused, with the window named, not left to the coach to discover. The window is the plan's PROPOSED 7 days: change it here with the rule.
 * Every other rule may be switched on with neither: its limit is the plan's, the athlete's target or the Long Road range, which the rules module
 * (N2-8b) reads, not this list. What a null threshold or day count MEANS for those rules is that module's call.
 */

export const RULE_KEYS = [
  // From logged amounts, the weight-cut plan and doses.
  'intake_kcal_below_target',
  'intake_protein_below_target',
  // Above the TOP of the coach's own range (build item 25, D16). For coaches only: not for any parent list until Question 4 (OD-2026-12-19-001) is answered.
  'intake_kcal_above_target',
  'intake_protein_above_target',
  'body_mass_descent_above_plan',
  'body_mass_unplanned_loss',
  'plan_target_below_minimum_weight',
  'dose_outside_range',
  // From check-in answers.
  'sleep_below_target',
  'checkin_fatigue_band',
  'checkin_soreness_band',
  'checkin_energy_scale_band',
  'session_quality_band',
] as const;
export type RuleKey = (typeof RULE_KEYS)[number];

/** The window, in days, that the day-count rules look at (plan 2.2: PROPOSED, a display choice). */
export const RULE_WINDOW_DAYS = 7;

export interface RuleNeeds {
  readonly threshold: boolean;
  readonly minDays: boolean;
}

const NEEDS_DAYS: RuleNeeds = { threshold: false, minDays: true };
const NEEDS_BAND: RuleNeeds = { threshold: true, minDays: false };
const NEEDS_NOTHING: RuleNeeds = { threshold: false, minDays: false };

export const RULE_NEEDS: Readonly<Record<RuleKey, RuleNeeds>> = {
  intake_kcal_below_target: NEEDS_DAYS,
  intake_protein_below_target: NEEDS_DAYS,
  intake_kcal_above_target: NEEDS_DAYS,
  intake_protein_above_target: NEEDS_DAYS,
  body_mass_descent_above_plan: NEEDS_NOTHING,
  body_mass_unplanned_loss: NEEDS_NOTHING,
  plan_target_below_minimum_weight: NEEDS_NOTHING,
  dose_outside_range: NEEDS_NOTHING,
  sleep_below_target: NEEDS_DAYS,
  checkin_fatigue_band: NEEDS_BAND,
  checkin_soreness_band: NEEDS_BAND,
  checkin_energy_scale_band: NEEDS_BAND,
  session_quality_band: NEEDS_BAND,
};

export function isRuleKey(value: unknown): value is RuleKey {
  return typeof value === 'string' && (RULE_KEYS as readonly string[]).includes(value);
}
