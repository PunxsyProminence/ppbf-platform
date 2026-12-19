import { DOSE_NOT_CHECKED_REASONS } from './athleteDoseCheck';
import type { SleepTargetRow } from './athleteNutritionTargets';
import {
  DOSE_REASON_READINGS,
  type DoseCheckForRule,
  dosesOutsideRangeFrom,
  doseReasonReading,
  planFactsFrom,
  sleepTargetLowFrom,
  weeklyLossPercentFrom,
} from './nutritionRecoveryFacts';

// The pure fact translations of the loader (NUTRI-2 N2-8a part 2a; App Overwatch's rulings of 2026-12-19).
const NOW = new Date('2026-12-19T12:00:00Z');
const check = (status: DoseCheckForRule['status'], reason: DoseCheckForRule['reason'] = null): DoseCheckForRule => ({ status, reason });

describe('every reason a dose can be not checked is mapped', () => {
  it('maps each reason the dose check can give, so a reason added without a mapping fails here (and the exhaustive switch fails the build)', () => {
    expect(DOSE_NOT_CHECKED_REASONS.length).toBeGreaterThanOrEqual(11);
    for (const reason of DOSE_NOT_CHECKED_REASONS) {
      expect({ reason, mapped: reason in DOSE_REASON_READINGS }).toEqual({ reason, mapped: true });
    }
    expect(Object.keys(DOSE_REASON_READINGS).sort()).toEqual([...DOSE_NOT_CHECKED_REASONS].sort());
  });

  it('no_rule_for_row and no_pick are not applicable; every other reason is unknown (split_not_checked included)', () => {
    expect(DOSE_REASON_READINGS.no_rule_for_row).toBe('not_applicable');
    expect(DOSE_REASON_READINGS.no_pick).toBe('not_applicable');
    const unknownReasons = DOSE_NOT_CHECKED_REASONS.filter((reason) => reason !== 'no_rule_for_row' && reason !== 'no_pick');
    for (const reason of unknownReasons) expect({ reason, reading: doseReasonReading(reason) }).toEqual({ reason, reading: 'unknown' });
    expect(DOSE_REASON_READINGS.split_not_checked).toBe('unknown');
    expect(DOSE_REASON_READINGS.no_dose_range_set).toBe('unknown');
    expect(DOSE_REASON_READINGS.long_road_unavailable).toBe('unknown');
    expect(DOSE_REASON_READINGS.check_failed).toBe('unknown');
    expect(DOSE_REASON_READINGS.typed_for_earlier_entry).toBe('unknown');
  });

  it('a reason that reaches run time unmapped reads as unknown, never clear', () => {
    expect(doseReasonReading('a_future_reason' as never)).toBe('unknown');
  });
});

describe('dosesOutsideRangeFrom', () => {
  it('a read that did not succeed is unknown (null); no entries from a successful read is 0', () => {
    expect(dosesOutsideRangeFrom(null)).toBeNull();
    expect(dosesOutsideRangeFrom([])).toBe(0);
  });

  it('counts the entries outside; all inside is 0', () => {
    expect(dosesOutsideRangeFrom([check('inside'), check('inside')])).toBe(0);
    expect(dosesOutsideRangeFrom([check('outside'), check('inside'), check('outside')])).toBe(2);
  });

  it('an entry that could not be checked makes it unknown (null) unless the reason is not applicable', () => {
    for (const reason of DOSE_NOT_CHECKED_REASONS.filter((candidate) => DOSE_REASON_READINGS[candidate] === 'unknown')) {
      expect({ reason, value: dosesOutsideRangeFrom([check('inside'), check('not_checked', reason)]) }).toEqual({ reason, value: null });
    }
    for (const reason of ['no_rule_for_row', 'no_pick'] as const) {
      expect({ reason, value: dosesOutsideRangeFrom([check('inside'), check('not_checked', reason)]) }).toEqual({ reason, value: 0 });
    }
    // Vitamin D alone (no Long Road number): nothing the rule can judge, so it does not block Ready.
    expect(dosesOutsideRangeFrom([check('not_checked', 'no_rule_for_row')])).toBe(0);
    expect(dosesOutsideRangeFrom([check('unavailable', 'check_failed')])).toBeNull();
    expect(dosesOutsideRangeFrom([check('unavailable')])).toBeNull();
    expect(dosesOutsideRangeFrom([check('not_checked', null)])).toBeNull();
    expect(dosesOutsideRangeFrom([check('mystery' as never)])).toBeNull();
  });

  it('a real exceedance is never hidden by an unknown entry', () => {
    expect(dosesOutsideRangeFrom([check('outside'), check('unavailable', 'check_failed'), check('not_checked', 'split_not_checked')])).toBe(1);
  });
});

describe('sleepTargetLowFrom', () => {
  const override = (min: number | null, max: number | null): SleepTargetRow => ({
    target_id: 't', athlete_id: 'a', min_hours: min, max_hours: max, source_key: 'coach', reason: 'x', set_by_account_id: 'c', set_by_role: 'coach', set_at: '2026-12-01T00:00:00Z',
  });

  it('age defaults: 13 to 17 and 18 and over have the sourced band\'s lower end; everyone else has none', () => {
    expect(sleepTargetLowFrom({ dob: '2010-01-01', override: null, now: NOW })).toBe(8); // 16
    expect(sleepTargetLowFrom({ dob: '2000-01-01', override: null, now: NOW })).toBe(8); // adult
    expect(sleepTargetLowFrom({ dob: '2013-12-20', override: null, now: NOW })).toBeNull(); // 13 tomorrow: 12 today
    expect(sleepTargetLowFrom({ dob: '2013-12-19', override: null, now: NOW })).toBe(8); // 13 today
    expect(sleepTargetLowFrom({ dob: '2008-12-19', override: null, now: NOW })).toBe(8); // 18 today: the adult band
    expect(sleepTargetLowFrom({ dob: '2016-01-01', override: null, now: NOW })).toBeNull(); // 10: waits for Question 2
    expect(sleepTargetLowFrom({ dob: '2020-01-01', override: null, now: NOW })).toBeNull(); // under 8
    expect(sleepTargetLowFrom({ dob: null, override: null, now: NOW })).toBeNull(); // no date of birth
  });

  it('a coach\'s band wins when set (both ends), for any age, and a cleared row is not an override', () => {
    expect(sleepTargetLowFrom({ dob: '2020-01-01', override: override(9, 11), now: NOW })).toBe(9);
    expect(sleepTargetLowFrom({ dob: null, override: override(7, 9), now: NOW })).toBe(7);
    expect(sleepTargetLowFrom({ dob: '2000-01-01', override: override(null, null), now: NOW })).toBe(8);
    expect(sleepTargetLowFrom({ dob: '2016-01-01', override: override(null, null), now: NOW })).toBeNull();
  });
});

describe('weeklyLossPercentFrom', () => {
  it('turns the summary\'s change (negative for a loss) into a positive loss; a gain is a negative loss; no change is unknown', () => {
    expect(weeklyLossPercentFrom({ percent: -2.5 })).toBe(2.5);
    expect(weeklyLossPercentFrom({ percent: 1.2 })).toBe(-1.2);
    expect(weeklyLossPercentFrom(null)).toBeNull();
    expect(weeklyLossPercentFrom({ percent: Number.NaN })).toBeNull();
  });
});

describe('planFactsFrom', () => {
  const head = (over: Partial<Parameters<typeof planFactsFrom>[0] extends readonly (infer H)[] | null ? H : never> = {}) => ({
    plan_id: 'p1', status: 'active', target_weight_kg: 60, descent_ceiling_pct_week: 1.5, minimum_weight_kg: 58, plan_seq: 1, ...over,
  });

  it('a read that did not succeed is all unknown', () => {
    expect(planFactsFrom(null)).toEqual({ planActive: null, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null });
  });

  it('no plan, or none active, is a KNOWN absence', () => {
    for (const heads of [[], [head({ status: 'draft' })], [head({ status: 'ended' }), head({ plan_id: 'p2', status: 'cancelled' })]]) {
      expect(planFactsFrom(heads)).toEqual({ planActive: false, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null });
    }
  });

  it('an active plan supplies its ceiling, target and minimum; the newest active head wins; a missing minimum stays null', () => {
    expect(planFactsFrom([head()])).toEqual({ planActive: true, planCeilingPercent: 1.5, planTargetKg: 60, planMinimumKg: 58 });
    expect(planFactsFrom([head({ plan_seq: 1, target_weight_kg: 60 }), head({ plan_id: 'p2', plan_seq: 5, target_weight_kg: 57 })]).planTargetKg).toBe(57);
    expect(planFactsFrom([head({ minimum_weight_kg: null })]).planMinimumKg).toBeNull();
    expect(planFactsFrom([head({ status: 'ended', plan_seq: 9 }), head({ plan_seq: 2 })]).planActive).toBe(true);
  });
});
