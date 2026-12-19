import {
  isTargetSet,
  mealPlanShapeError,
  NUTRITION_TARGET_KINDS,
  nutritionTargetShapeError,
  TARGET_SOURCE_KEY,
  type NutritionTargetInput,
  type NutritionTargetRow,
} from './athleteNutritionTargets';

const target = (over: Partial<NutritionTargetInput> = {}): NutritionTargetInput => ({
  kind: 'energy_kcal_day', valueMin: 2400, valueMax: 2800, method: 'coach_entered', reason: 'Camp starts Monday', ...over,
});

describe('a coach\'s nutrition target is checked before anything is written', () => {
  it('accepts a low and a high, one alone, and a clear (both null) for every kind', () => {
    for (const kind of NUTRITION_TARGET_KINDS) {
      const edge = kind === 'energy_kcal_day' || kind === 'fluid_ml_day' ? 20000 : 50;
      expect(nutritionTargetShapeError(target({ kind, valueMin: 0, valueMax: edge }))).toBeNull();
      expect(nutritionTargetShapeError(target({ kind, valueMin: 1, valueMax: null }))).toBeNull();
      expect(nutritionTargetShapeError(target({ kind, valueMin: null, valueMax: 2 }))).toBeNull();
      expect(nutritionTargetShapeError(target({ kind, valueMin: null, valueMax: null, reason: 'No longer needed' }))).toBeNull();
    }
    expect(nutritionTargetShapeError(target({ kind: 'protein_g_kg_day', valueMin: 1.6, valueMax: 2.2, method: 'equation_helper' }))).toBeNull();
    expect(nutritionTargetShapeError(target({ kind: 'protein_g_kg_day', valueMin: 1.123, valueMax: 1.124 }))).toBeNull();
  });

  it('refuses typing slips: out of range, NaN, infinite, more than three decimals, low above high', () => {
    const bad: Array<[string, Partial<NutritionTargetInput>]> = [
      ['energy over', { valueMax: 20001 }],
      ['energy negative', { valueMin: -1 }],
      ['per-kg over', { kind: 'fat_g_kg_day', valueMin: 0.5, valueMax: 50.1 }],
      ['NaN low', { valueMin: Number.NaN }],
      ['infinite high', { valueMax: Number.POSITIVE_INFINITY }],
      ['fourth decimal', { kind: 'protein_g_kg_day', valueMin: 1.2345, valueMax: 2 }],
      ['low above high', { valueMin: 3000, valueMax: 2000 }],
      ['text as a number', { valueMin: '2400' as unknown as number }],
    ];
    for (const [label, over] of bad) expect({ label, refused: nutritionTargetShapeError(target(over)) !== null }).toEqual({ label, refused: true });
  });

  it('refuses an unknown kind or method and requires a reason of 1 to 500 characters after trimming', () => {
    expect(nutritionTargetShapeError(target({ kind: 'sodium' as never }))).toMatch(/kind must be/);
    expect(nutritionTargetShapeError(target({ method: 'ai_suggested' as never }))).toMatch(/method must be/);
    expect(nutritionTargetShapeError(target({ reason: '' }))).toBe('a reason is required');
    expect(nutritionTargetShapeError(target({ reason: '   ' }))).toBe('a reason is required');
    expect(nutritionTargetShapeError(target({ reason: undefined as unknown as string }))).toBe('a reason is required');
    expect(nutritionTargetShapeError(target({ reason: 'r'.repeat(500) }))).toBeNull();
    expect(nutritionTargetShapeError(target({ reason: 'r'.repeat(501) }))).toMatch(/500/);
  });

  it('chooses the source key from the method, never from a caller', () => {
    expect(TARGET_SOURCE_KEY).toEqual({ coach_entered: 'coach', equation_helper: 'S6' });
  });

  it('a cleared row is not a target in force', () => {
    const row = (valueMin: number | null, valueMax: number | null) => ({ value_min: valueMin, value_max: valueMax }) as NutritionTargetRow;
    expect(isTargetSet(row(2400, null))).toBe(true);
    expect(isTargetSet(row(null, 2800))).toBe(true);
    expect(isTargetSet(row(null, null))).toBe(false);
    expect(isTargetSet(null)).toBe(false);
  });
});

describe('a coach\'s meal plan is checked before anything is written', () => {
  it('accepts text with a start and an optional end, and a withdrawal (text null) with the dates', () => {
    expect(mealPlanShapeError({ planText: 'Oats and eggs before training', startsOn: '2026-12-20', endsOn: null })).toBeNull();
    expect(mealPlanShapeError({ planText: 'x', startsOn: '2026-12-20', endsOn: '2026-12-20' })).toBeNull();
    expect(mealPlanShapeError({ planText: null, startsOn: '2026-12-20', endsOn: '2027-01-02' })).toBeNull();
    expect(mealPlanShapeError({ planText: 'p'.repeat(4000), startsOn: '2026-12-20', endsOn: null })).toBeNull();
  });

  it('refuses empty or oversize text, bad dates and an end before the start', () => {
    expect(mealPlanShapeError({ planText: '   ', startsOn: '2026-12-20', endsOn: null })).toMatch(/cannot be empty/);
    expect(mealPlanShapeError({ planText: 'p'.repeat(4001), startsOn: '2026-12-20', endsOn: null })).toMatch(/4000/);
    expect(mealPlanShapeError({ planText: 'x', startsOn: '2026-02-30', endsOn: null })).toMatch(/starts_on/);
    expect(mealPlanShapeError({ planText: 'x', startsOn: '20/12/2026', endsOn: null })).toMatch(/starts_on/);
    expect(mealPlanShapeError({ planText: 'x', startsOn: '2026-12-20', endsOn: '2026-13-01' })).toMatch(/ends_on/);
    expect(mealPlanShapeError({ planText: 'x', startsOn: '2026-12-20', endsOn: '2026-12-19' })).toMatch(/before/);
    expect(mealPlanShapeError({ planText: 5 as unknown as string, startsOn: '2026-12-20', endsOn: null })).toMatch(/plan_text/);
  });
});
