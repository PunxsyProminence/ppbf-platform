import { type DoseCheckInput, type DoseCheckView, decideDoseCheck } from './athleteDoseCheck';
import type { DoseRangeRow } from './athleteDoseRanges';
import { longRoadRulesFrom } from './longRoadSupplementTable';

// The pure decision of the dose check (NUTRI-2 N2-7 part c2). The database half is in athleteDoseAmountsRoutes.pg.test.ts.
const TABLE = longRoadRulesFrom([{ groups: [{ blocks: [{ type: 'table', rows: [
  { Supplement: 'Creatine monohydrate', Dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' },
  { Supplement: 'Caffeine', Dosing: '3–6 mg/kg, 45–60 min pre-competition' },
  { Supplement: 'Sodium bicarbonate', Dosing: '0.2–0.3 g/kg, 60–150 min pre-event, or split-dose protocols' },
  { Supplement: 'Vitamin D', Dosing: 'Per blood results' },
] }] }] }]);

const dose = (over: Partial<DoseCheckInput['dose']> = {}): DoseCheckInput['dose'] => ({ amount: 4, unit: 'g', per: 'day', split: false, typed_for_use_id: null, ...over });
const entryOf = (pick: string | null, over: Partial<NonNullable<DoseCheckInput['use']>> = {}): DoseCheckInput['use'] => ({ long_road_pick: pick, started_on: '2026-12-01', ended_on: null, ...over });
const coachRange = (over: Partial<DoseRangeRow> = {}): DoseRangeRow => ({
  range_id: 'r1', athlete_id: 'a', long_road_pick: 'Creatine monohydrate', range_low: 2, range_high: 3, unit: 'g', per: 'day', reason: 'x',
  set_by_account_id: 'c', set_by_role: 'coach', set_at: '2026-12-01T00:00:00Z', ...over,
});
const input = (over: Partial<DoseCheckInput> = {}): DoseCheckInput => ({
  dose: dose(), use: entryOf('Creatine monohydrate'), isAdult: true, bodyMassKg: null, longRoad: TABLE, coachRange: null, ...over,
});
const check = (over: Partial<DoseCheckInput> = {}): DoseCheckView => decideDoseCheck(input(over));

describe('an adult, against the Long Road', () => {
  it('says inside in the plan\'s words, without a tick, green or OK', () => {
    const view = check();
    expect(view).toMatchObject({ status: 'inside', reference: 'long_road', reason: null, direction: null });
    expect(view.line).toBe('Inside the Long Road range. This compares numbers; it is not advice to take it.');
  });

  it('says below and above, naming the range and that it only compares', () => {
    expect(check({ dose: dose({ amount: 2 }) })).toMatchObject({ status: 'outside', direction: 'below', reference: 'long_road' });
    const above = check({ dose: dose({ amount: 25 }) });
    expect(above).toMatchObject({ status: 'outside', direction: 'above' });
    expect(above.line).toBe('Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.');
  });

  it('allows creatine loading only on a short closed entry, counting both end days', () => {
    expect(check({ dose: dose({ amount: 20 }), use: entryOf('Creatine monohydrate', { started_on: '2026-12-01', ended_on: '2026-12-07' }) }).status).toBe('inside');
    expect(check({ dose: dose({ amount: 20 }), use: entryOf('Creatine monohydrate', { started_on: '2026-12-01', ended_on: '2026-12-08' }) }).status).toBe('outside');
    expect(check({ dose: dose({ amount: 20 }) }).status).toBe('outside');
  });

  it('matches the pick the way the plan says: trimmed, any case', () => {
    expect(check({ use: entryOf('  caffeine ') , dose: dose({ amount: 4, unit: 'mg_per_kg', per: 'dose' }) }).status).toBe('inside');
  });

  it('needs a weigh-in for a per-kg range and says so when there is none', () => {
    const mgOfCaffeine = dose({ amount: 300, unit: 'mg', per: 'dose' });
    const none = check({ use: entryOf('Caffeine'), dose: mgOfCaffeine });
    expect(none).toMatchObject({ status: 'not_checked', reason: 'no_recent_weighin', line: 'No recent weigh-in: ask the coach' });
    expect(check({ use: entryOf('Caffeine'), dose: mgOfCaffeine, bodyMassKg: 75 })).toMatchObject({ status: 'inside', compared: { value: 4, unit: 'mg_per_kg', body_mass_kg: 75 } });
  });

  it('does not check a split bicarbonate dose, or a pick with no numeric row, or an unmatched pick', () => {
    expect(check({ use: entryOf('Sodium bicarbonate'), dose: dose({ amount: 0.25, unit: 'g_per_kg', per: 'dose', split: true }) })).toMatchObject({ status: 'not_checked', reason: 'split_not_checked' });
    expect(check({ use: entryOf('Vitamin D') })).toMatchObject({ status: 'not_checked', reason: 'no_rule_for_row' });
    expect(check({ use: entryOf('Mystery powder') })).toMatchObject({ status: 'not_checked', reason: 'no_rule_for_row' });
    expect(check({ use: entryOf(null) })).toMatchObject({ status: 'not_checked', reason: 'no_pick' });
    expect(check({ use: entryOf('   ') })).toMatchObject({ status: 'not_checked', reason: 'no_pick' });
    expect(check({ use: null })).toMatchObject({ status: 'not_checked', reason: 'no_pick' });
  });

  it('says the table could not be read, and checks nothing, when it is unavailable', () => {
    for (const reason of ['no_current_track', 'no_supplement_table', 'ambiguous_table', 'malformed_table', 'no_numeric_rows'] as const) {
      expect(check({ longRoad: { available: false, reason } })).toMatchObject({ status: 'not_checked', reason: 'long_road_unavailable', range: null, compared: null });
    }
  });

  it('does not check units or per that cannot be compared', () => {
    expect(check({ dose: dose({ unit: 'mmol' }) })).toMatchObject({ status: 'not_checked', reason: 'unit_not_comparable' });
    expect(check({ dose: dose({ per: 'dose' }) })).toMatchObject({ status: 'not_checked', reason: 'per_not_comparable' });
    expect(check({ dose: dose({ amount: -1 }) })).toMatchObject({ status: 'not_checked', reason: 'bad_amount' });
  });
});

describe('a coach\'s range', () => {
  it('overrides the Long Road for an adult, compared as set', () => {
    const view = check({ coachRange: coachRange() });
    expect(view).toMatchObject({ status: 'outside', direction: 'above', reference: 'coach_range' });
    expect(view.line).toBe('Above the range your coach set (2–3 g/day). This compares numbers; ask your coach.');
    expect(check({ coachRange: coachRange(), dose: dose({ amount: 2.5 }) }).line).toBe('Inside the range your coach set. This compares numbers; it is not advice to take it.');
  });

  it('applies even when the Long Road table could not be read', () => {
    expect(check({ coachRange: coachRange(), longRoad: { available: false, reason: 'malformed_table' }, dose: dose({ amount: 2.5 }) }).status).toBe('inside');
  });

  it('is the only range for a minor, and loading gets no exemption there', () => {
    expect(check({ isAdult: false, coachRange: coachRange(), dose: dose({ amount: 2.5 }) }).status).toBe('inside');
    expect(check({ isAdult: false, coachRange: coachRange({ range_low: 3, range_high: 5 }), dose: dose({ amount: 20 }), use: entryOf('Creatine monohydrate', { ended_on: '2026-12-03' }) }).status).toBe('outside');
  });

  it('ignores a cleared range (any null) and falls back', () => {
    expect(check({ coachRange: coachRange({ range_low: null, range_high: null, unit: null, per: null }) }).reference).toBe('long_road');
  });
});

describe('a minor, or an athlete with no date of birth', () => {
  it('is never compared with a Long Road number: with no coach range it says "No dose range set: ask the coach"', () => {
    const view = check({ isAdult: false });
    expect(view).toMatchObject({ status: 'not_checked', reason: 'no_dose_range_set', reference: null, range: null, compared: null });
    expect(view.line).toBe('No dose range set: ask the coach');
    // Even a dose far inside the adult Long Road range.
    expect(check({ isAdult: false, dose: dose({ amount: 4 }) }).status).toBe('not_checked');
  });
});

describe('a dose typed for an earlier version of the entry', () => {
  it('is not checked against the new words, whoever the athlete is', () => {
    for (const isAdult of [true, false]) {
      expect(check({ isAdult, dose: dose({ typed_for_use_id: 'old-use' }), coachRange: coachRange() })).toMatchObject({ status: 'not_checked', reason: 'typed_for_earlier_entry' });
    }
  });
});

describe('the words', () => {
  it('never carry a tick, a green or an OK, and every not-checked line says what to do or why', () => {
    const views: DoseCheckView[] = [
      check(), check({ dose: dose({ amount: 1 }) }), check({ dose: dose({ amount: 30 }) }), check({ isAdult: false }),
      check({ use: entryOf(null) }), check({ use: entryOf('Vitamin D') }), check({ longRoad: { available: false, reason: 'ambiguous_table' } }),
      check({ coachRange: coachRange(), dose: dose({ amount: 2.5 }) }), check({ dose: dose({ typed_for_use_id: 'x' }) }),
      check({ use: entryOf('Caffeine'), dose: dose({ unit: 'mg', per: 'dose', amount: 300 }) }),
    ];
    for (const view of views) {
      expect(view.line).not.toMatch(/\bOK\b|✓|✔|✅|green|\bsafe\b|recommend/i);
      expect(view.line.length).toBeGreaterThan(10);
    }
  });
});
