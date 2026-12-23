import { exactProduct } from '@/src/shared/exactDecimal';
import { RULE_KEYS, RULE_NEEDS, type RuleKey } from '@/src/shared/nutritionRecoveryRuleKeys';
import { SESSION_QUALITY_DIRECTION } from '@/src/shared/sessionLogScale';
import { WELLNESS_SCALES } from '@/src/shared/wellnessScales';

import {
  type EffectiveRuleSetting,
  type RuleFacts,
  type RuleResult,
  bandThresholdRange,
  evaluateRule,
  evaluateRules,
  labelFor,
} from './nutritionRecoveryRuleEngine';

// The pure rules (NUTRI-2 N2-8a part 1; plan 2.2 to 2.4; App Overwatch's rulings of 2026-12-19).
const NONE: RuleFacts = {
  fatigue: [], soreness: [], energy: [], sessionQuality: [], sleepHours: [], sleepTargetLow: null, intakeKcal: [], kcalTarget: null, kcalTargetMax: null, intakeProteinG: [], proteinTargetG: null, proteinTargetMaxG: null,
  weeklyLossPercent: null, planCeilingPercent: null, planActive: null, planTargetKg: null, planMinimumKg: null, dosesOutsideRange: null,
};
const facts = (over: Partial<RuleFacts> = {}): RuleFacts => ({ ...NONE, ...over });
const on = (over: Partial<EffectiveRuleSetting> = {}): EffectiveRuleSetting => ({ enabled: true, threshold: null, min_days: null, drafts_hold: false, ...over });
const state = (key: RuleKey, setting: EffectiveRuleSetting | undefined, f: RuleFacts) => evaluateRule(key, setting, f).state;

describe('the band rules read their direction from where it is recorded', () => {
  const direction = (key: 'fatigue' | 'soreness' | 'energy') => WELLNESS_SCALES.find((scale) => scale.key === key)?.direction;

  it('fatigue and soreness are higher-is-worse: outside AT OR ABOVE the threshold', () => {
    expect(direction('fatigue')).toBe('higher_is_worse');
    expect(direction('soreness')).toBe('higher_is_worse');
    for (const [key, series] of [['checkin_fatigue_band', 'fatigue'], ['checkin_soreness_band', 'soreness']] as const) {
      const setting = on({ threshold: 3 });
      expect(state(key, setting, facts({ [series]: [2, 3, 4] }))).toBe('outside'); // average 3: at the threshold
      expect(state(key, setting, facts({ [series]: [2, 2, 3] }))).toBe('inside'); // average 2.33
      expect(state(key, setting, facts({ [series]: [5, 5] }))).toBe('outside');
    }
  });

  it('the energy scale and session quality are higher-is-better: outside AT OR BELOW the threshold', () => {
    expect(direction('energy')).toBe('higher_is_better');
    expect(SESSION_QUALITY_DIRECTION).toBe('higher_is_better');
    for (const [key, series] of [['checkin_energy_scale_band', 'energy'], ['session_quality_band', 'sessionQuality']] as const) {
      const setting = on({ threshold: 3 });
      expect(state(key, setting, facts({ [series]: [2, 3, 4] }))).toBe('outside'); // average 3: at the threshold
      expect(state(key, setting, facts({ [series]: [4, 4, 5] }))).toBe('inside');
      expect(state(key, setting, facts({ [series]: [1] }))).toBe('outside');
    }
  });

  it('skipped answers are left out of the average and the count; no answers is not enough data, never inside', () => {
    const setting = on({ threshold: 3 });
    expect(evaluateRule('checkin_fatigue_band', setting, facts({ fatigue: [null, 4, null, 4] }))).toMatchObject({ state: 'outside', observed: 4, limit: 3 });
    expect(state('checkin_fatigue_band', setting, facts({ fatigue: [null, null, null] }))).toBe('not_enough_data');
    expect(state('checkin_fatigue_band', setting, facts({ fatigue: [] }))).toBe('not_enough_data');
    expect(state('checkin_fatigue_band', setting, facts({ fatigue: [Number.NaN as unknown as number] }))).toBe('not_enough_data');
  });

  it('a threshold outside the answer\'s own scale (1 to 5) leaves the rule not set up, and so does a missing one', () => {
    for (const threshold of [null, 0, 0.5, 5.5, 6, 100, Number.NaN]) {
      expect({ threshold, state: state('checkin_fatigue_band', on({ threshold }), facts({ fatigue: [5, 5] })) }).toEqual({ threshold, state: 'not_set_up' });
    }
    for (const threshold of [1, 3, 5]) expect(state('checkin_fatigue_band', on({ threshold }), facts({ fatigue: [3] }))).not.toBe('not_set_up');
    expect(bandThresholdRange('checkin_fatigue_band')).toEqual({ min: 1, max: 5 });
    expect(bandThresholdRange('session_quality_band')).toEqual({ min: 1, max: 5 });
    expect(bandThresholdRange('sleep_below_target')).toBeNull();
  });

  it('min_days is not used by a band rule', () => {
    expect(state('checkin_soreness_band', on({ threshold: 3, min_days: null }), facts({ soreness: [4] }))).toBe('outside');
    expect(state('checkin_soreness_band', on({ threshold: 3, min_days: 7 }), facts({ soreness: [4] }))).toBe('outside');
  });
});

describe('a rule that is off, or whose needs are unmet, is not set up (no default number is ever invented)', () => {
  it('no setting, or switched off, is not set up for every rule', () => {
    for (const key of RULE_KEYS) {
      expect({ key, state: state(key, undefined, facts()) }).toEqual({ key, state: 'not_set_up' });
      expect({ key, state: state(key, on({ enabled: false, threshold: 3, min_days: 3 }), facts()) }).toEqual({ key, state: 'not_set_up' });
    }
  });

  it('every rule that needs a day count is not set up without a valid one (a whole number from 1 to 7)', () => {
    for (const key of RULE_KEYS.filter((candidate) => RULE_NEEDS[candidate].minDays)) {
      for (const minDays of [null, 0, 8, 2.5, -1]) {
        expect({ key, minDays, state: state(key, on({ min_days: minDays }), facts()) }).toEqual({ key, minDays, state: 'not_set_up' });
      }
      expect(state(key, on({ min_days: 3 }), facts())).toBe('not_enough_data');
    }
  });

  it('a rule that needs nothing runs on its facts with a null threshold and day count, and ignores any it is given', () => {
    for (const key of RULE_KEYS.filter((candidate) => !RULE_NEEDS[candidate].minDays && !RULE_NEEDS[candidate].threshold)) {
      expect({ key, state: state(key, on(), facts()) }).toEqual({ key, state: 'not_enough_data' });
      expect({ key, state: state(key, on({ threshold: 99, min_days: 99 }), facts()) }).toEqual({ key, state: 'not_enough_data' });
    }
  });
});

describe('the day-count rules', () => {
  it('sleep: the 7-day average below the target\'s lower end, only with at least min_days answered nights', () => {
    const setting = on({ min_days: 3 });
    const base = { sleepTargetLow: 8 };
    expect(evaluateRule('sleep_below_target', setting, facts({ ...base, sleepHours: [6, 7, 7, null, 6] }))).toMatchObject({ state: 'outside', limit: 8 });
    expect(state('sleep_below_target', setting, facts({ ...base, sleepHours: [8, 9, 8.5] }))).toBe('inside');
    expect(state('sleep_below_target', setting, facts({ ...base, sleepHours: [6, 6] }))).toBe('not_enough_data'); // a single bad night, or two, never warns
    expect(state('sleep_below_target', setting, facts({ ...base, sleepHours: [] }))).toBe('not_enough_data');
    expect(state('sleep_below_target', setting, facts({ sleepTargetLow: null, sleepHours: [6, 6, 6] }))).toBe('not_enough_data'); // no target set: ask the coach
    expect(state('sleep_below_target', setting, facts({ ...base, sleepHours: [8, 8, 8] }))).toBe('inside'); // exactly at the lower end is inside
  });

  it('intake: the logged amount below the target on at least min_days days; unlogged days are unknown, not clear', () => {
    const setting = on({ min_days: 3 });
    expect(evaluateRule('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [2000, 2100, 2200, 2600, null, null, null] }))).toMatchObject({ state: 'outside', observed: 3, limit: 2500 });
    // Four days logged, one below, three unlogged: they could still reach 3.
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [2000, 2600, 2700, 2800, null, null, null] }))).toBe('not_enough_data');
    // All seven logged, only two below: inside, we know.
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [2000, 2000, 2600, 2700, 2800, 2900, 3000] }))).toBe('inside');
    // Six logged, one unlogged, two below: 2 + 1 = 3 could still reach it.
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [2000, 2000, 2600, 2700, 2800, 2900, null] }))).toBe('not_enough_data');
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: null, intakeKcal: [1, 1, 1, 1, 1, 1, 1] }))).toBe('not_enough_data');
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [] }))).toBe('not_enough_data');
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [2500, 2500, 2500, 2500, 2500, 2500, 2500] }))).toBe('inside'); // at the target is not below it
    expect(evaluateRule('intake_protein_below_target', on({ min_days: 1 }), facts({ proteinTargetG: 150, intakeProteinG: [100] }))).toMatchObject({ state: 'outside', observed: 1, limit: 150 });
  });
});

describe('the overage rules: only above a valid top of the coach\'s own range (build item 25, D16)', () => {
  const setting = on({ min_days: 3 });
  const RULES = [
    ['intake_kcal_above_target', 'intakeKcal', 'kcalTarget', 'kcalTargetMax'],
    ['intake_protein_above_target', 'intakeProteinG', 'proteinTargetG', 'proteinTargetMaxG'],
  ] as const;

  it.each(RULES)('%s: days above the top reach the coach\'s day count; exactly at the top is not above it', (key, series, low, top) => {
    const range = { [low]: 100, [top]: 200 };
    expect(evaluateRule(key, setting, facts({ ...range, [series]: [201, 250, 300, 150, null, null, null] }))).toMatchObject({ state: 'outside', observed: 3, limit: 200 });
    expect(state(key, setting, facts({ ...range, [series]: [200, 200, 200, 200, 200, 200, 200] }))).toBe('inside');
    expect(state(key, setting, facts({ ...range, [series]: [201, 201, 150, 150, 150, 150, 150] }))).toBe('inside');
    // Unlogged days are unknown, not clear.
    expect(state(key, setting, facts({ ...range, [series]: [201, 201, 150, 150, 150, 150, null] }))).toBe('not_enough_data');
    expect(state(key, setting, facts({ ...range, [series]: [] }))).toBe('not_enough_data');
    // Below the range is the other rule's business.
    expect(state(key, setting, facts({ ...range, [series]: [1, 1, 1, 1, 1, 1, 1] }))).toBe('inside');
    // A top alone ("up to 200") is a valid top, and equal ends are one number.
    expect(state(key, setting, facts({ [low]: null, [top]: 200, [series]: [201, 201, 201] }))).toBe('outside');
    expect(state(key, setting, facts({ [low]: 200, [top]: 200, [series]: [201, 201, 201] }))).toBe('outside');
  });

  it.each(RULES)('%s: no range, no top, a reversed range or an unusable top is unknown, never an alert and never clear', (key, series, low, top) => {
    const high = [9999, 9999, 9999, 9999, 9999, 9999, 9999];
    for (const range of [{}, { [low]: 100 }, { [low]: 300, [top]: 200 }, { [top]: Number.NaN }]) {
      expect({ range, result: evaluateRule(key, setting, facts({ ...range, [series]: high })) }).toEqual({ range, result: expect.objectContaining({ state: 'not_enough_data', observed: null, limit: null }) });
    }
  });

  it('a cited range is information: protein far above every cited number is no alert without a coach\'s top, nor inside the coach\'s range', () => {
    const grams = [400, 400, 400, 400, 400, 400, 400]; // 5 g/kg for 80 kg; the pinned general reference ends at 2
    expect(state('intake_protein_above_target', setting, facts({ proteinTargetG: 100, intakeProteinG: grams }))).toBe('not_enough_data');
    expect(state('intake_protein_above_target', setting, facts({ proteinTargetG: 100, proteinTargetMaxG: 450, intakeProteinG: grams }))).toBe('inside');
  });

  it('an exact protein range is compared exactly, never as its nearest number (PR #2977 round 3, F1)', () => {
    // 1.4 g/kg x 51.07142857142857 kg is exactly 71.499999999999998 g, whose nearest number is 71.5.
    const range = { proteinTargetG: exactProduct(1.2, 51.07142857142857), proteinTargetMaxG: exactProduct(1.4, 51.07142857142857) };
    expect(evaluateRule('intake_protein_above_target', setting, facts({ ...range, intakeProteinG: [71.5, 71.5, 71.5, 71.5, 71.5, 71.5, 71.5] })))
      .toMatchObject({ state: 'outside', observed: 7, limit: 71.5 }); // above it every day; the limit SHOWS as 71.5
    expect(state('intake_protein_above_target', setting, facts({ ...range, intakeProteinG: [71.4, 71.4, 71.4, 71.4, 71.4, 71.4, 71.4] }))).toBe('inside');
    // The low end the same way: 1.1 x 50 is exactly 55, so 55 g is not below it, and equal ends are one number, not a reversed range.
    const one = { proteinTargetG: exactProduct(1.1, 50), proteinTargetMaxG: exactProduct(1.1, 50), intakeProteinG: [55, 55, 55, 55, 55, 55, 55] };
    expect(evaluateRule('intake_protein_below_target', setting, facts(one))).toMatchObject({ state: 'inside', observed: 0, limit: 55 });
    expect(evaluateRule('intake_protein_above_target', setting, facts(one))).toMatchObject({ state: 'inside', observed: 0, limit: 55 });
    // A reversed exact range is unknown, as with numbers.
    expect(state('intake_protein_above_target', setting, facts({ proteinTargetG: exactProduct(1.5, 50), proteinTargetMaxG: exactProduct(1.4, 50), intakeProteinG: [999, 999, 999] }))).toBe('not_enough_data');
  });

  it('the label says which side of the range, with no number and no word about the body', () => {
    const label = labelFor(evaluateRules({ intake_kcal_above_target: setting, intake_protein_above_target: setting }, facts({
      kcalTarget: 2000, kcalTargetMax: 2500, intakeKcal: [3000, 3000, 3000], proteinTargetG: 100, proteinTargetMaxG: 150, intakeProteinG: [200, 200, 200],
    })));
    expect(label.text).toBe('Check first: calories above the coach\'s range, protein above the coach\'s range');
    expect(label.text).not.toMatch(/\d|fat|muscle|fluid|growth/i);
  });
});

describe('a series longer than the window is cut to its newest days', () => {
  it('counts at most RULE_WINDOW_DAYS days, so an old day never counts and the unlogged count cannot go negative', () => {
    const setting = on({ min_days: 3 });
    // Ten days, the newest seven all above target; the three old low days are outside the window.
    const tenDays = [1000, 1000, 1000, 2600, 2700, 2800, 2900, 3000, 3100, 3200];
    expect(state('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: tenDays }))).toBe('inside');
    // Newest seven all logged and three below: outside, whatever came before.
    expect(evaluateRule('intake_kcal_below_target', setting, facts({ kcalTarget: 2500, intakeKcal: [3000, 3000, 3000, 3000, 2000, 2000, 2000, 2600, 2700, 2800] }))).toMatchObject({ state: 'outside', observed: 3 });
    // A band average also reads only the newest seven.
    expect(evaluateRule('checkin_fatigue_band', on({ threshold: 3 }), facts({ fatigue: [5, 5, 5, 1, 1, 1, 1, 1, 1, 1] }))).toMatchObject({ state: 'inside', observed: 1 });
  });
});

describe('the fact rules', () => {
  it('weight coming off faster than the plan ceiling; no plan or no weigh-ins is not enough data', () => {
    const setting = on();
    expect(state('body_mass_descent_above_plan', setting, facts({ weeklyLossPercent: 2, planCeilingPercent: 1.5 }))).toBe('outside');
    expect(state('body_mass_descent_above_plan', setting, facts({ weeklyLossPercent: 1.5, planCeilingPercent: 1.5 }))).toBe('inside');
    expect(state('body_mass_descent_above_plan', setting, facts({ weeklyLossPercent: 2, planCeilingPercent: null }))).toBe('not_enough_data');
    expect(state('body_mass_descent_above_plan', setting, facts({ weeklyLossPercent: null, planCeilingPercent: 1.5 }))).toBe('not_enough_data');
  });

  it('unplanned loss: more than the Long Road\'s about 1% a week with no active plan; with a plan it does not apply', () => {
    const setting = on();
    expect(evaluateRule('body_mass_unplanned_loss', setting, facts({ weeklyLossPercent: 1.4, planActive: false }))).toMatchObject({ state: 'outside', limit: 1 });
    expect(state('body_mass_unplanned_loss', setting, facts({ weeklyLossPercent: 1, planActive: false }))).toBe('inside');
    expect(state('body_mass_unplanned_loss', setting, facts({ weeklyLossPercent: 3, planActive: true }))).toBe('inside');
    expect(state('body_mass_unplanned_loss', setting, facts({ weeklyLossPercent: 3, planActive: null }))).toBe('not_enough_data');
    expect(state('body_mass_unplanned_loss', setting, facts({ weeklyLossPercent: null, planActive: false }))).toBe('not_enough_data');
  });

  it('a plan target below its minimum weight; either missing is not enough data', () => {
    const setting = on();
    expect(state('plan_target_below_minimum_weight', setting, facts({ planTargetKg: 54, planMinimumKg: 55 }))).toBe('outside');
    expect(state('plan_target_below_minimum_weight', setting, facts({ planTargetKg: 55, planMinimumKg: 55 }))).toBe('inside');
    expect(state('plan_target_below_minimum_weight', setting, facts({ planTargetKg: 54, planMinimumKg: null }))).toBe('not_enough_data');
  });

  it('an athlete KNOWN to have no plan reads inside on both plan rules; an unknown plan status stays not enough data', () => {
    const setting = on();
    for (const key of ['body_mass_descent_above_plan', 'plan_target_below_minimum_weight'] as const) {
      expect({ key, state: state(key, setting, facts({ planActive: false })) }).toEqual({ key, state: 'inside' });
      expect({ key, state: state(key, setting, facts({ planActive: null })) }).toEqual({ key, state: 'not_enough_data' });
    }
    // A plan that is active but missing its ceiling or minimum is still unknown, never clear.
    expect(state('body_mass_descent_above_plan', setting, facts({ planActive: true, weeklyLossPercent: 2, planCeilingPercent: null }))).toBe('not_enough_data');
    expect(state('plan_target_below_minimum_weight', setting, facts({ planActive: true, planTargetKg: 54, planMinimumKg: null }))).toBe('not_enough_data');
    // An active plan still fires on its facts.
    expect(state('plan_target_below_minimum_weight', setting, facts({ planActive: true, planTargetKg: 54, planMinimumKg: 55 }))).toBe('outside');
    // With both plan rules inside and nothing else on, the label can be Ready.
    expect(labelFor(evaluateRules({ body_mass_descent_above_plan: setting, plan_target_below_minimum_weight: setting }, facts({ planActive: false }))).text).toBe('Ready');
  });

  it('a dose outside its range only raises an alert: any dose outside is outside; no check result is not enough data', () => {
    const setting = on();
    expect(state('dose_outside_range', setting, facts({ dosesOutsideRange: 1 }))).toBe('outside');
    expect(state('dose_outside_range', setting, facts({ dosesOutsideRange: 0 }))).toBe('inside');
    expect(state('dose_outside_range', setting, facts({ dosesOutsideRange: null }))).toBe('not_enough_data');
  });
});

describe('evaluateRules and the labels (plan 2.2, exactly)', () => {
  const results = (settings: Partial<Record<RuleKey, EffectiveRuleSetting>>, f: RuleFacts): RuleResult[] => evaluateRules(settings, f);

  it('returns every rule in the plan\'s order', () => {
    expect(results({}, facts()).map((entry) => entry.key)).toEqual([...RULE_KEYS]);
  });

  it('"Not set up": no input is turned on', () => {
    expect(labelFor(results({}, facts()))).toEqual({ kind: 'not_set_up', text: 'Not set up', outside: [] });
    // Rules switched on but missing what they need are still not set up.
    expect(labelFor(results({ checkin_fatigue_band: on({ threshold: null }), sleep_below_target: on({ min_days: null }) }, facts())).text).toBe('Not set up');
  });

  it('"Not enough data": an input that is on has no data (never "Ready")', () => {
    expect(labelFor(results({ checkin_fatigue_band: on({ threshold: 3 }) }, facts())).text).toBe('Not enough data');
    expect(labelFor(results({ checkin_fatigue_band: on({ threshold: 3 }), dose_outside_range: on() }, facts({ fatigue: [1], dosesOutsideRange: null }))).text).toBe('Not enough data');
  });

  it('"Check first: <input>": names every input outside its band, and outranks "Not enough data"', () => {
    const label = labelFor(results({ checkin_fatigue_band: on({ threshold: 3 }), checkin_energy_scale_band: on({ threshold: 2 }), sleep_below_target: on({ min_days: 3 }) }, facts({ fatigue: [4, 4], energy: [1] })));
    expect(label).toEqual({ kind: 'check_first', text: 'Check first: tiredness, energy', outside: ['checkin_energy_scale_band', 'checkin_fatigue_band'].sort((a, b) => RULE_KEYS.indexOf(a as RuleKey) - RULE_KEYS.indexOf(b as RuleKey)) });
  });

  it('"Ready": at least one input on, every one with data, all inside', () => {
    const label = labelFor(results({ checkin_fatigue_band: on({ threshold: 4 }), dose_outside_range: on() }, facts({ fatigue: [2, 3], dosesOutsideRange: 0 })));
    expect(label).toEqual({ kind: 'ready', text: 'Ready', outside: [] });
  });

  it('a label never carries a number or a check-in value, only text and the names of inputs', () => {
    const label = labelFor(results({ checkin_fatigue_band: on({ threshold: 3 }) }, facts({ fatigue: [4.5, 4.5] })));
    expect(Object.keys(label).sort()).toEqual(['kind', 'outside', 'text']);
    expect(label.text).not.toMatch(/\d/);
  });
});

describe('an unknown rule is a code error, never a silent inside', () => {
  it('throws for a key it has no evaluation for', () => {
    expect(() => evaluateRule('not_a_rule' as RuleKey, on({ threshold: 3 }), facts())).toThrow(/no evaluation/);
  });
});
