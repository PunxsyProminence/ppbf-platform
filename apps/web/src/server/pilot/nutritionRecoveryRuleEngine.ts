import { SESSION_QUALITY_DIRECTION, SESSION_QUALITY_MAX, SESSION_QUALITY_MIN } from '@/src/shared/sessionLogScale';
import { isRuleKey, RULE_KEYS, RULE_NEEDS, RULE_WINDOW_DAYS, type RuleKey } from '@/src/shared/nutritionRecoveryRuleKeys';
import { WELLNESS_SCALES, type WellnessDirection } from '@/src/shared/wellnessScales';
import { nutritionValue } from '@/src/shared/nutritionRecoverySources';
import { compareExact, decimalOf, nearestNumber, type ExactDecimal } from '@/src/shared/exactDecimal';

/**
 * The nutrition and recovery rules, as pure decisions (lane NUTRI-2, N2-8a part 1; docs/current/NUTRI2_PLAN.md sections 2.2, 2.3, 2.4 and 4.3; the owner's "B" ruling
 * of 2026-12-19, OD-2026-12-19-001; App Overwatch's rulings of 2026-12-19 on band direction, unmet needs and the split). NO database, no clock, no athlete lookup:
 * the loader (N2-8a part 2) reads the facts and hands them here; this module only DECIDES and WORDS.
 *
 * FOR EACH RULE, ONE STATE:
 *   not_set_up       the coach has not switched it on for this athlete, or a number it NEEDS (RULE_NEEDS) is missing or not valid: it counts as no input turned on.
 *                    A default number is never invented.
 *   not_enough_data  it is on, and what it reads is missing: unknown is never shown as clear (plan 2.2).
 *   outside          the input is outside its band, or past its limit.
 *   inside           inside it, with the data to say so.
 *
 * BANDS. The four band rules (fatigue, soreness, energy scale, session quality) compare the 7-day average of the answers with the coach's threshold, which is in the
 * answer's own scale (1 to 5) and must be inside it. The direction is READ from where it is recorded, never written here: wellnessScales.ts for fatigue, soreness and
 * energy, sessionLogScale.ts for session quality. A higher_is_worse rule is outside at or ABOVE its threshold; a higher_is_better rule at or BELOW it. A skipped answer is
 * null and is left out of the average and the count (as wellnessTrend.ts does); no answers in the window is not_enough_data, never inside. min_days is not used by them.
 *
 * DAY-COUNT RULES. sleep_below_target: the 7-day average of sleep_hours below the target's lower end, only with at least min_days answered nights (a single night never
 * warns, plan 2.4). intake_*_below_target: the logged amount below the target on at least min_days days of the last 7 (plan 2.1). A day with no log is not "below": but
 * if the unlogged days could still bring the count to min_days, the answer is not_enough_data, not inside.
 *
 * intake_*_above_target (build item 25, D16): the same count, of days ABOVE THE TOP of the coach's own range. The top is the only limit: a cited range or a published
 * distribution range is information for the coach and never a limit here. No top set, or a range whose low end is above its top, is not_enough_data, never an alert.
 * The protein range is grams per kg times body mass, so the loader hands both ends over EXACTLY (RuleLimit) and both rules compare with them exactly (PR #2977 round 3).
 *
 * FACT RULES (need nothing, run on facts; missing facts are not_enough_data): body_mass_descent_above_plan (weekly loss above the plan's ceiling),
 * body_mass_unplanned_loss (weekly loss above the Long Road's about 1% with no active plan; with an active plan the rule does not apply and reads inside),
 * plan_target_below_minimum_weight (both read inside when the athlete is KNOWN to have no plan, planActive === false; unknown stays not enough data),
 * dose_outside_range (any dose in force outside its range: the dose check's results, a warning, nothing refused; 0 only when no entries or every check is inside, null when any
 * entry could not be checked).
 *
 * WHAT THIS DOES NOT DECIDE (Jason's open questions): what a dose outside its range does to a save (Question 1; the rule only raises an alert), weight cuts for under-18s
 * (Question 3; it evaluates only the plan facts it is given, nothing minor-specific), whether a parent sees an alert (Question 4; there is no parent path here).
 *
 * LABELS (plan 2.2, exactly): "Not set up", "Not enough data", "Check first: <input>", "Ready". An outside input is shown even when another input lacks data
 * ("Check first" outranks "Not enough data": a coach must not miss a real exceedance because something else is unknown). "Ready" needs at least one input on, every input
 * on with data, and all inside. A label never carries a number or a check-in value, only the names of the inputs outside their bands.
 */

export type RuleState = 'not_set_up' | 'not_enough_data' | 'outside' | 'inside';

/** The effective setting for one rule and athlete (the athlete's override, else the gym's; the settings module resolves it). */
export interface EffectiveRuleSetting {
  readonly enabled: boolean;
  readonly threshold: number | null;
  readonly min_days: number | null;
  readonly drafts_hold: boolean;
}

/** Per-day values, OLDEST FIRST, for the last RULE_WINDOW_DAYS days (a longer series is cut to its newest days); null is a skipped or missing day and is left out. */
export type DaySeries = readonly (number | null)[];

export interface RuleFacts {
  readonly fatigue: DaySeries;
  readonly soreness: DaySeries;
  readonly energy: DaySeries;
  readonly sessionQuality: DaySeries;
  readonly sleepHours: DaySeries;
  /** The lower end of the athlete's sleep target band, hours per 24 h; null = none set. */
  readonly sleepTargetLow: number | null;
  readonly intakeKcal: DaySeries;
  readonly kcalTarget: number | null;
  /** The top of the coach's energy range, as stored; null = no top set. */
  readonly kcalTargetMax: number | null;
  readonly intakeProteinG: DaySeries;
  /** The low end of the coach's protein range in grams a day; null = none set, or no body mass to work it out from. The loader gives it EXACTLY (RuleLimit). */
  readonly proteinTargetG: RuleLimit | null;
  /** The top of the coach's protein range in grams a day; null = no top set, or no body mass to work it out from. The loader gives it EXACTLY (RuleLimit). */
  readonly proteinTargetMaxG: RuleLimit | null;
  /** Body mass falling, as a positive percent per week; null = not enough weigh-ins. */
  readonly weeklyLossPercent: number | null;
  /** The plan's weekly ceiling in percent per week; null = no plan. */
  readonly planCeilingPercent: number | null;
  /** Whether a weight-cut plan is active; false = known to have none; null = unknown. */
  readonly planActive: boolean | null;
  readonly planTargetKg: number | null;
  readonly planMinimumKg: number | null;
  /**
   * How many doses in force are outside their range. 0 = the athlete has NO dose entries in the window (read from a query that succeeded) or every entry's check is
   * inside; null = UNKNOWN: any entry whose check is not_checked or unavailable (no coach range for a minor, the Long Road table unavailable, the check failed), or
   * the query did not succeed. A dose nobody could check is unknown, and unknown is never clear (App Overwatch, 2026-12-19).
   */
  readonly dosesOutsideRange: number | null;
}

/**
 * A limit a logged amount is compared with: a stored number, or a product worked out exactly (the protein range, g/kg x body mass; PR #2977 round 3). A product is never
 * turned back into a number before the comparison: 1.4 x 51.07142857142857 is 71.499999999999998, whose nearest number is 71.5, so a logged 71.5 would read as at the
 * top when it is above it. A result shows the limit as its nearest number (`limit`).
 */
export type RuleLimit = number | ExactDecimal;

export interface RuleResult {
  readonly key: RuleKey;
  readonly state: RuleState;
  /** The number compared (an average, a count of days, a loss percent), for the alert row. Null when nothing was compared. Never shown on a label. */
  readonly observed: number | null;
  /** The limit it was compared with (the threshold, the target, the ceiling). */
  readonly limit: number | null;
  readonly drafts_hold: boolean;
}

/** The names a label shows for an input (PROPOSED copy): plain words, never a condition name. */
export const RULE_INPUT_NAMES: Readonly<Record<RuleKey, string>> = {
  intake_kcal_below_target: 'calories',
  intake_protein_below_target: 'protein',
  intake_kcal_above_target: 'calories above the coach\'s range',
  intake_protein_above_target: 'protein above the coach\'s range',
  body_mass_descent_above_plan: 'weight coming off faster than planned',
  body_mass_unplanned_loss: 'weight coming off with no plan',
  plan_target_below_minimum_weight: 'plan target below the minimum weight',
  dose_outside_range: 'a supplement amount',
  sleep_below_target: 'sleep',
  checkin_fatigue_band: 'tiredness',
  checkin_soreness_band: 'soreness',
  checkin_energy_scale_band: 'energy',
  session_quality_band: 'session quality',
};

const BAND_SCALE: Readonly<Partial<Record<RuleKey, { series: keyof RuleFacts; direction: WellnessDirection; min: number; max: number }>>> = (() => {
  const scale = (key: 'fatigue' | 'soreness' | 'energy') => {
    const found = WELLNESS_SCALES.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`wellness scale ${key} is missing`);
    return found;
  };
  // The wellness scales share the 1 to 5 range (WELLNESS_SCALE_MIN and MAX); the session-quality scale records its own.
  return {
    checkin_fatigue_band: { series: 'fatigue', direction: scale('fatigue').direction, min: 1, max: 5 },
    checkin_soreness_band: { series: 'soreness', direction: scale('soreness').direction, min: 1, max: 5 },
    checkin_energy_scale_band: { series: 'energy', direction: scale('energy').direction, min: 1, max: 5 },
    session_quality_band: { series: 'sessionQuality', direction: SESSION_QUALITY_DIRECTION, min: SESSION_QUALITY_MIN, max: SESSION_QUALITY_MAX },
  };
})();

/** The threshold range of a band rule, so the settings module can refuse a number outside the scale. Null for a rule with no band. */
export function bandThresholdRange(key: RuleKey): { min: number; max: number } | null {
  const scale = BAND_SCALE[key];
  return scale ? { min: scale.min, max: scale.max } : null;
}

/** The answered values of the last RULE_WINDOW_DAYS days of a series: a longer series is cut to its newest days, so no rule counts more than the window. */
const answered = (series: DaySeries): number[] => series.slice(-RULE_WINDOW_DAYS).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const result = (key: RuleKey, setting: EffectiveRuleSetting, state: RuleState, observed: number | null, limit: number | null): RuleResult =>
  ({ key, state, observed, limit, drafts_hold: setting.drafts_hold });

/** Whether the setting is on and has every number the rule needs (and a valid one): otherwise the rule is not set up. */
function isSetUp(key: RuleKey, setting: EffectiveRuleSetting | undefined): boolean {
  if (!setting || setting.enabled !== true) return false;
  const needs = RULE_NEEDS[key];
  if (needs.threshold) {
    const range = bandThresholdRange(key);
    if (setting.threshold === null || !Number.isFinite(setting.threshold)) return false;
    if (range && (setting.threshold < range.min || setting.threshold > range.max)) return false;
  }
  if (needs.minDays) {
    if (setting.min_days === null || !Number.isInteger(setting.min_days) || setting.min_days < 1 || setting.min_days > RULE_WINDOW_DAYS) return false;
  }
  return true;
}

/** Where a logged value stands against a limit: below (-1), at (0) or above (1). A stored number compares as a number (it is the stored decimal); an exact product
 *  compares exactly. A limit that is not a number (NaN) is neither below nor above, as with plain < and >. */
function versus(value: number, limit: RuleLimit): -1 | 0 | 1 {
  if (typeof limit === 'number') return value < limit ? -1 : value > limit ? 1 : 0;
  const exact = decimalOf(value);
  return exact === null ? 0 : compareExact(exact, limit);
}

const shown = (limit: RuleLimit | null): number | null => (limit === null || typeof limit === 'number' ? limit : nearestNumber(limit));

/** Whether a range's low end is not above its top, exactly when either is a product. */
function lowNotAboveTop(low: RuleLimit, top: RuleLimit): boolean {
  if (typeof low === 'number' && typeof top === 'number') return low <= top;
  const a = typeof low === 'number' ? decimalOf(low) : low;
  const b = typeof top === 'number' ? decimalOf(top) : top;
  return a !== null && b !== null && compareExact(a, b) <= 0;
}

/** The top of a coach's range when it can be compared with, else null: there must be a top, and a low end (if set) must not be above it. */
const validTop = (low: RuleLimit | null, top: RuleLimit | null): RuleLimit | null =>
  (top !== null && (typeof top !== 'number' || Number.isFinite(top)) && (low === null || lowNotAboveTop(low, top)) ? top : null);

const UNPLANNED_LOSS_PERCENT = (nutritionValue('UNPLANNED_LOSS')?.value as { percentBodyMassPerWeek: number } | null | undefined)?.percentBodyMassPerWeek;

/** One rule's result. Pure. */
export function evaluateRule(key: RuleKey, setting: EffectiveRuleSetting | undefined, facts: RuleFacts): RuleResult {
  // A key this module has no evaluation for is a code error, never a silent "inside" or "not set up".
  if (!isRuleKey(key)) throw new Error(`no evaluation for rule ${String(key)}`);
  if (setting === undefined || !isSetUp(key, setting)) return { key, state: 'not_set_up', observed: null, limit: null, drafts_hold: setting?.drafts_hold === true };
  const band = BAND_SCALE[key];
  if (band) {
    const values = answered(facts[band.series] as DaySeries);
    const threshold = setting.threshold as number;
    if (values.length === 0) return result(key, setting, 'not_enough_data', null, threshold);
    const average = mean(values);
    const worse = band.direction === 'higher_is_worse' ? average >= threshold : average <= threshold;
    return result(key, setting, worse ? 'outside' : 'inside', average, threshold);
  }
  const minDays = setting.min_days as number;
  switch (key) {
    case 'sleep_below_target': {
      const nights = answered(facts.sleepHours);
      if (facts.sleepTargetLow === null || nights.length === 0) return result(key, setting, 'not_enough_data', null, facts.sleepTargetLow);
      if (nights.length < minDays) return result(key, setting, 'not_enough_data', mean(nights), facts.sleepTargetLow);
      const average = mean(nights);
      return result(key, setting, average < facts.sleepTargetLow ? 'outside' : 'inside', average, facts.sleepTargetLow);
    }
    case 'intake_kcal_below_target':
    case 'intake_protein_below_target': {
      const series = key === 'intake_kcal_below_target' ? facts.intakeKcal : facts.intakeProteinG;
      const target = key === 'intake_kcal_below_target' ? facts.kcalTarget : facts.proteinTargetG;
      const logged = answered(series);
      if (target === null || logged.length === 0) return result(key, setting, 'not_enough_data', null, shown(target));
      const below = logged.filter((value) => versus(value, target) < 0).length;
      if (below >= minDays) return result(key, setting, 'outside', below, shown(target));
      const unlogged = RULE_WINDOW_DAYS - logged.length;
      // Unlogged days are unknown, not clear: if they could still reach the count, say so.
      return result(key, setting, below + unlogged >= minDays ? 'not_enough_data' : 'inside', below, shown(target));
    }
    case 'intake_kcal_above_target':
    case 'intake_protein_above_target': {
      const kcal = key === 'intake_kcal_above_target';
      const logged = answered(kcal ? facts.intakeKcal : facts.intakeProteinG);
      const top = kcal ? validTop(facts.kcalTarget, facts.kcalTargetMax) : validTop(facts.proteinTargetG, facts.proteinTargetMaxG);
      if (top === null || logged.length === 0) return result(key, setting, 'not_enough_data', null, shown(top));
      const above = logged.filter((value) => versus(value, top) > 0).length;
      if (above >= minDays) return result(key, setting, 'outside', above, shown(top));
      return result(key, setting, above + (RULE_WINDOW_DAYS - logged.length) >= minDays ? 'not_enough_data' : 'inside', above, shown(top));
    }
    case 'body_mass_descent_above_plan':
      // No plan is a KNOWN fact (read from a query that succeeded): nothing to be above, so inside. An unknown plan status (null) stays not enough data.
      if (facts.planActive === false) return result(key, setting, 'inside', null, null);
      if (facts.weeklyLossPercent === null || facts.planCeilingPercent === null) return result(key, setting, 'not_enough_data', facts.weeklyLossPercent, facts.planCeilingPercent);
      return result(key, setting, facts.weeklyLossPercent > facts.planCeilingPercent ? 'outside' : 'inside', facts.weeklyLossPercent, facts.planCeilingPercent);
    case 'body_mass_unplanned_loss':
      if (facts.planActive === null || facts.weeklyLossPercent === null || UNPLANNED_LOSS_PERCENT === undefined) return result(key, setting, 'not_enough_data', facts.weeklyLossPercent, UNPLANNED_LOSS_PERCENT ?? null);
      if (facts.planActive) return result(key, setting, 'inside', facts.weeklyLossPercent, UNPLANNED_LOSS_PERCENT);
      return result(key, setting, facts.weeklyLossPercent > UNPLANNED_LOSS_PERCENT ? 'outside' : 'inside', facts.weeklyLossPercent, UNPLANNED_LOSS_PERCENT);
    case 'plan_target_below_minimum_weight':
      // No plan is a known fact: there is no target to be below the minimum. Unknown (null) stays not enough data.
      if (facts.planActive === false) return result(key, setting, 'inside', null, null);
      if (facts.planTargetKg === null || facts.planMinimumKg === null) return result(key, setting, 'not_enough_data', facts.planTargetKg, facts.planMinimumKg);
      return result(key, setting, facts.planTargetKg < facts.planMinimumKg ? 'outside' : 'inside', facts.planTargetKg, facts.planMinimumKg);
    case 'dose_outside_range':
      if (facts.dosesOutsideRange === null) return result(key, setting, 'not_enough_data', null, null);
      return result(key, setting, facts.dosesOutsideRange > 0 ? 'outside' : 'inside', facts.dosesOutsideRange, 0);
    default:
      // A band rule never reaches here; an unknown key is a code error, never a silent "inside".
      throw new Error(`no evaluation for rule ${key}`);
  }
}

/** Every rule, in the plan's order. A rule with no setting at all is not set up. */
export function evaluateRules(settings: Readonly<Partial<Record<RuleKey, EffectiveRuleSetting>>>, facts: RuleFacts): RuleResult[] {
  return RULE_KEYS.map((key) => evaluateRule(key, settings[key], facts));
}

export type RecoveryLabelKind = 'not_set_up' | 'not_enough_data' | 'check_first' | 'ready';

/** The label for one athlete and day. Carries the text and the NAMES of the inputs outside their bands; never a number or a check-in value. */
export interface RecoveryLabel {
  readonly kind: RecoveryLabelKind;
  readonly text: string;
  readonly outside: readonly RuleKey[];
}

export const LABEL_NOT_SET_UP = 'Not set up';
export const LABEL_NOT_ENOUGH_DATA = 'Not enough data';
export const LABEL_READY = 'Ready';

/** The plan's four labels (2.2) from the rule results. Pure. */
export function labelFor(results: readonly RuleResult[]): RecoveryLabel {
  const on = results.filter((entry) => entry.state !== 'not_set_up');
  if (on.length === 0) return { kind: 'not_set_up', text: LABEL_NOT_SET_UP, outside: [] };
  const outside = on.filter((entry) => entry.state === 'outside').map((entry) => entry.key);
  if (outside.length > 0) {
    return { kind: 'check_first', text: `Check first: ${outside.map((key) => RULE_INPUT_NAMES[key]).join(', ')}`, outside };
  }
  if (on.some((entry) => entry.state === 'not_enough_data')) return { kind: 'not_enough_data', text: LABEL_NOT_ENOUGH_DATA, outside: [] };
  return { kind: 'ready', text: LABEL_READY, outside: [] };
}
