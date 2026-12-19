import {
  doseRangeShapeError,
  isRangeSet,
  rangesInForce,
  tidyPick,
  type DoseRangeInput,
  type DoseRangeRow,
} from './athleteDoseRanges';

const input = (over: Partial<DoseRangeInput> = {}): DoseRangeInput => ({
  longRoadPick: 'Creatine monohydrate', rangeLow: 3, rangeHigh: 5, unit: 'g', per: 'day', reason: 'Coach\'s call for this athlete', ...over,
});

describe('a coach\'s dose range is checked before anything is written', () => {
  it('accepts a range, its edges, three decimals, every unit and per, and a clear (all four null)', () => {
    expect(doseRangeShapeError(input())).toBeNull();
    expect(doseRangeShapeError(input({ rangeLow: 0, rangeHigh: 100000 }))).toBeNull();
    expect(doseRangeShapeError(input({ rangeLow: 1.123, rangeHigh: 1.123 }))).toBeNull();
    for (const unit of ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'] as const) expect(doseRangeShapeError(input({ unit }))).toBeNull();
    for (const per of ['dose', 'day'] as const) expect(doseRangeShapeError(input({ per }))).toBeNull();
    expect(doseRangeShapeError(input({ rangeLow: null, rangeHigh: null, unit: null, per: null, reason: 'No longer needed' }))).toBeNull();
  });

  it('refuses a half-null range, typing slips, a low above the high, a bad unit or per, a bad pick and a missing reason', () => {
    const bad: Array<[string, Partial<DoseRangeInput>]> = [
      ['only a low', { rangeHigh: null }], ['only a high', { rangeLow: null }], ['no unit', { unit: null }], ['no per', { per: null }],
      ['unit and per but no numbers', { rangeLow: null, rangeHigh: null }],
      ['negative', { rangeLow: -1 }], ['over the bound', { rangeHigh: 100001 }], ['four decimals', { rangeLow: 1.2345, rangeHigh: 2 }],
      ['NaN', { rangeLow: Number.NaN }], ['infinite', { rangeHigh: Number.POSITIVE_INFINITY }], ['low above high', { rangeLow: 6, rangeHigh: 5 }],
      ['unknown unit', { unit: 'oz' as never }], ['unknown per', { per: 'week' as never }],
      ['no pick', { longRoadPick: '' }], ['blank pick', { longRoadPick: '   ' }], ['pick too long', { longRoadPick: 'p'.repeat(121) }],
      ['no reason', { reason: '' }], ['blank reason', { reason: '   ' }], ['reason too long', { reason: 'r'.repeat(501) }],
    ];
    for (const [label, over] of bad) expect({ label, error: doseRangeShapeError(input(over)) }).toEqual({ label, error: expect.any(String) });
    expect(doseRangeShapeError(input({ rangeLow: null, rangeHigh: null, unit: null, per: null, reason: ' ' }))).toBe('a reason is required');
  });

  it('tidies a pick without changing its case', () => {
    expect(tidyPick('  Creatine   monohydrate ')).toBe('Creatine monohydrate');
    expect(doseRangeShapeError(input({ longRoadPick: 'p'.repeat(120) }))).toBeNull();
    expect(doseRangeShapeError(input({ longRoadPick: ` ${'p'.repeat(120)} ` }))).toBeNull();
  });
});

describe('the range in force per pick', () => {
  const row = (id: string, pick: string, low: number | null, over: Partial<DoseRangeRow> = {}): DoseRangeRow => ({
    range_id: id, athlete_id: 'a', long_road_pick: pick, range_low: low, range_high: low === null ? null : low + 2, unit: low === null ? null : 'g', per: low === null ? null : 'day',
    reason: 'r', set_by_account_id: 'c', set_by_role: 'coach', set_at: '2026-12-19T00:00:00Z', ...over,
  });

  it('is the newest row per pick, and a pick whose newest row is a clear has none', () => {
    const newestFirst = [row('4', 'Caffeine', null), row('3', 'Creatine', 4), row('2', 'Caffeine', 1), row('1', 'Creatine', 3)];
    expect(rangesInForce(newestFirst).map((r) => r.range_id)).toEqual(['3']);
    expect(rangesInForce([])).toEqual([]);
  });

  it('treats two spellings of a pick as one pick (the dose check matches the same way)', () => {
    const newestFirst = [row('2', ' creatine  MONOHYDRATE ', 4), row('1', 'Creatine monohydrate', 3)];
    expect(rangesInForce(newestFirst).map((r) => r.range_id)).toEqual(['2']);
    expect(rangesInForce([row('2', 'Creatine', null), row('1', 'creatine', 3)])).toEqual([]);
  });

  it('a cleared row sets nothing', () => {
    expect(isRangeSet(row('1', 'x', 3))).toBe(true);
    expect(isRangeSet(row('1', 'x', null))).toBe(false);
    expect(isRangeSet(null)).toBe(false);
  });
});
