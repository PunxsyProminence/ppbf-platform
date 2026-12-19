import { isRuleKey, RULE_KEYS, RULE_NEEDS, RULE_WINDOW_DAYS } from './nutritionRecoveryRuleKeys';

describe('the nutrition and recovery rule keys', () => {
  it('are lower-case words and underscores, the shape the settings tables check, and never the bare word energy', () => {
    for (const key of RULE_KEYS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]{2,59}$/);
      expect(key).not.toBe('energy');
    }
    expect(new Set(RULE_KEYS).size).toBe(RULE_KEYS.length);
    expect(RULE_KEYS).toHaveLength(11);
  });

  it('every key says what it needs, and only the intake, sleep and coach-band rules need anything', () => {
    expect(Object.keys(RULE_NEEDS).sort()).toEqual([...RULE_KEYS].sort());
    const needing = RULE_KEYS.filter((key) => RULE_NEEDS[key].threshold || RULE_NEEDS[key].minDays).sort();
    expect(needing).toEqual([
      'checkin_energy_scale_band', 'checkin_fatigue_band', 'checkin_soreness_band', 'intake_kcal_below_target',
      'intake_protein_below_target', 'session_quality_band', 'sleep_below_target',
    ]);
    for (const key of RULE_KEYS) expect(RULE_NEEDS[key].threshold && RULE_NEEDS[key].minDays).toBe(false);
  });

  it('the window the day-count rules look at is the plan\'s proposed 7 days', () => {
    expect(RULE_WINDOW_DAYS).toBe(7);
  });

  it('accepts only the listed keys', () => {
    expect(isRuleKey('sleep_below_target')).toBe(true);
    for (const bad of ['energy', 'Sleep_below_target', 'sleep below target', '', null, undefined, 5, 'toString']) expect(isRuleKey(bad)).toBe(false);
  });
});
