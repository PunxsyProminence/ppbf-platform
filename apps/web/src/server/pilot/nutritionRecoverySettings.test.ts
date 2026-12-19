import {
  athleteRuleShapeError,
  effectiveRule,
  gymRuleShapeError,
  isRemoval,
  type AthleteRuleSettingRow,
  type RuleSettingInput,
  type RuleSettingRow,
} from './nutritionRecoverySettings';

const input = (over: Partial<RuleSettingInput> = {}): RuleSettingInput => ({
  ruleKey: 'body_mass_unplanned_loss', enabled: true, threshold: 1, minDays: null, draftsHold: false, reason: 'Camp starts Monday', ...over,
});

describe('a gym default is checked before anything is written', () => {
  it('accepts a real setting, the typing-slip edges and an off switch', () => {
    expect(gymRuleShapeError(input())).toBeNull();
    expect(gymRuleShapeError(input({ threshold: 0 }))).toBeNull();
    expect(gymRuleShapeError(input({ threshold: 100000, minDays: 60 }))).toBeNull();
    expect(gymRuleShapeError(input({ threshold: 1.123 }))).toBeNull();
    expect(gymRuleShapeError(input({ enabled: false, threshold: null, draftsHold: false }))).toBeNull();
  });

  it('refuses a missing switch, a rule not on the list, typing slips and a missing reason', () => {
    const bad: Array<[string, Partial<RuleSettingInput>]> = [
      ['enabled null (a gym default is always a real setting)', { enabled: null }],
      ['drafts_hold null', { draftsHold: null }],
      ['unknown rule', { ruleKey: 'energy' as never }],
      ['threshold over the bound', { threshold: 100001 }],
      ['negative threshold', { threshold: -1 }],
      ['four decimals', { threshold: 1.2345 }],
      ['NaN', { threshold: Number.NaN }],
      ['min_days zero', { minDays: 0 }],
      ['min_days 61', { minDays: 61 }],
      ['min_days a fraction', { minDays: 2.5 }],
      ['no reason', { reason: '' }],
      ['blank reason', { reason: '   ' }],
      ['reason too long', { reason: 'r'.repeat(501) }],
    ];
    for (const [label, over] of bad) expect({ label, error: gymRuleShapeError(input(over)) }).toEqual({ label, error: expect.any(String) });
  });

  it('a day count above the window the rule looks at is refused, on or off, naming the window; other rules keep the table bounds', () => {
    for (const ruleKey of ['intake_kcal_below_target', 'intake_protein_below_target', 'sleep_below_target'] as const) {
      expect(gymRuleShapeError(input({ ruleKey, threshold: null, minDays: 7 }))).toBeNull();
      for (const enabled of [true, false]) expect(gymRuleShapeError(input({ ruleKey, enabled, threshold: null, minDays: 8 }))).toMatch(/last 7 days/);
      expect(athleteRuleShapeError(input({ ruleKey, threshold: null, minDays: 8 }))).toMatch(/last 7 days/);
    }
    expect(gymRuleShapeError(input({ ruleKey: 'body_mass_unplanned_loss', minDays: 60 }))).toBeNull();
  });

  it('a rule that needs a day count or a band edge cannot be switched on without it, but can be switched off', () => {
    for (const ruleKey of ['intake_kcal_below_target', 'intake_protein_below_target', 'sleep_below_target'] as const) {
      expect(gymRuleShapeError(input({ ruleKey, threshold: null, minDays: null }))).toMatch(/needs min_days/);
      expect(gymRuleShapeError(input({ ruleKey, threshold: null, minDays: 3 }))).toBeNull();
      expect(gymRuleShapeError(input({ ruleKey, enabled: false, threshold: null, minDays: null }))).toBeNull();
    }
    for (const ruleKey of ['checkin_fatigue_band', 'checkin_soreness_band', 'checkin_energy_scale_band', 'session_quality_band'] as const) {
      expect(gymRuleShapeError(input({ ruleKey, threshold: null }))).toMatch(/needs a threshold/);
      expect(gymRuleShapeError(input({ ruleKey, threshold: 4 }))).toBeNull();
      expect(gymRuleShapeError(input({ ruleKey, enabled: false, threshold: null }))).toBeNull();
    }
    // The rules whose limit is the plan's, the target's or the Long Road range need neither.
    for (const ruleKey of ['body_mass_descent_above_plan', 'plan_target_below_minimum_weight', 'dose_outside_range'] as const) {
      expect(gymRuleShapeError(input({ ruleKey, threshold: null, minDays: null }))).toBeNull();
    }
  });
});

describe('an athlete override is checked before anything is written', () => {
  it('accepts an override (enabled and drafts_hold set) and a removal (all four null)', () => {
    expect(athleteRuleShapeError(input())).toBeNull();
    expect(athleteRuleShapeError(input({ enabled: false, threshold: null, draftsHold: false }))).toBeNull();
    expect(athleteRuleShapeError(input({ enabled: null, threshold: null, minDays: null, draftsHold: null, reason: 'Back to the gym default' }))).toBeNull();
  });

  it('refuses every half-null mix, and a removal still needs a reason', () => {
    const bad: Array<[string, Partial<RuleSettingInput>]> = [
      ['enabled null with a threshold', { enabled: null, draftsHold: null }],
      ['enabled set, drafts_hold null', { draftsHold: null }],
      ['drafts_hold set, enabled null', { enabled: null, threshold: null }],
      ['removal with a day count left in', { enabled: null, threshold: null, minDays: 3, draftsHold: null }],
      ['removal with no reason', { enabled: null, threshold: null, minDays: null, draftsHold: null, reason: ' ' }],
      ['unknown rule', { ruleKey: 'sleep' as never }],
    ];
    for (const [label, over] of bad) expect({ label, error: athleteRuleShapeError(input(over)) }).toEqual({ label, error: expect.any(String) });
  });

  it('an override that switches a day-count rule on still needs the day count in the same row', () => {
    expect(athleteRuleShapeError(input({ ruleKey: 'sleep_below_target', threshold: null, minDays: null }))).toMatch(/needs min_days/);
    expect(athleteRuleShapeError(input({ ruleKey: 'sleep_below_target', threshold: null, minDays: 3 }))).toBeNull();
  });
});

describe('what wins for one rule', () => {
  const row = (over: Partial<RuleSettingRow> = {}): RuleSettingRow => ({
    setting_id: 's', rule_key: 'sleep_below_target', enabled: true, threshold: null, min_days: 3, drafts_hold: false, source_key: 'coach', reason: 'r',
    set_by_account_id: 'c', set_by_role: 'coach', set_at: '2026-12-19T00:00:00Z', ...over,
  });
  const override = (over: Partial<AthleteRuleSettingRow> = {}): AthleteRuleSettingRow => ({ ...row(), athlete_id: 'a', ...over });

  it('an override replaces the whole setting: a null day count in it means none, not the gym\'s', () => {
    const gym = row({ min_days: 5 });
    const mine = override({ enabled: true, min_days: null, drafts_hold: true });
    expect(effectiveRule('sleep_below_target', gym, mine)).toEqual({ rule_key: 'sleep_below_target', origin: 'athlete', setting: mine });
    expect(effectiveRule('sleep_below_target', gym, mine).setting?.min_days).toBeNull();
  });

  it('a removal, or no override, follows the gym, and with neither nothing is set', () => {
    const gym = row();
    const removal = override({ enabled: null, threshold: null, min_days: null, drafts_hold: null });
    expect(isRemoval(removal)).toBe(true);
    expect(isRemoval(override())).toBe(false);
    expect(effectiveRule('sleep_below_target', gym, removal)).toMatchObject({ origin: 'gym', setting: gym });
    expect(effectiveRule('sleep_below_target', gym, null)).toMatchObject({ origin: 'gym', setting: gym });
    expect(effectiveRule('sleep_below_target', null, removal)).toEqual({ rule_key: 'sleep_below_target', origin: 'none', setting: null });
    expect(effectiveRule('sleep_below_target', null, null)).toEqual({ rule_key: 'sleep_below_target', origin: 'none', setting: null });
  });
});

describe('a band rule\'s threshold is inside the answer\'s own scale (1 to 5)', () => {
  const band = (over: Partial<RuleSettingInput> = {}): RuleSettingInput => ({
    ruleKey: 'checkin_fatigue_band', enabled: true, threshold: 3, minDays: null, draftsHold: false, reason: 'Camp starts Monday', ...over,
  });

  it('accepts 1 to 5 and refuses anything outside, on or off', () => {
    for (const threshold of [1, 2.5, 5]) expect(gymRuleShapeError(band({ threshold }))).toBeNull();
    for (const ruleKey of ['checkin_fatigue_band', 'checkin_soreness_band', 'checkin_energy_scale_band', 'session_quality_band'] as const) {
      for (const threshold of [0, 0.9, 5.1, 6, 100]) {
        expect({ ruleKey, threshold, error: typeof gymRuleShapeError(band({ ruleKey, threshold })) }).toEqual({ ruleKey, threshold, error: 'string' });
        expect(typeof gymRuleShapeError(band({ ruleKey, threshold, enabled: false }))).toBe('string');
      }
    }
    expect(String(gymRuleShapeError(band({ threshold: 6 })))).toMatch(/1 to 5/);
  });

  it('leaves the other rules\' thresholds alone (their typing-slip bounds only)', () => {
    expect(gymRuleShapeError({ ruleKey: 'body_mass_unplanned_loss', enabled: true, threshold: 100, minDays: null, draftsHold: false, reason: 'x' })).toBeNull();
  });
});
