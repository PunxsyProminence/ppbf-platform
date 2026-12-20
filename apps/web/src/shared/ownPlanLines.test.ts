import { coachTargetLine, NUMBER_BOX_TARGET_KIND, TARGET_UNIT_WORDS, targetRangeWords } from './ownPlanLines';
import { NUMBER_BOX_KEYS } from './nutritionLogLines';

// The coach's target shown beside a number (NUTRI-2 N2-11a step 5): the STORED numbers exactly as stored (no rounding, no reformatting beyond the en dash and the unit), in the units
// the kind names; one end only reads "at least" / "up to"; none set is nothing; nothing is compared or converted.

describe('targetRangeWords', () => {
  it('shows the stored numbers as stored: a decimal stays a decimal, a whole number stays whole, nothing is rounded', () => {
    expect(targetRangeWords(1.6, 2.2)).toBe('1.6–2.2');
    expect(targetRangeWords(0.35, 1.125)).toBe('0.35–1.125');
    expect(targetRangeWords(2200, 2600)).toBe('2200–2600');
    expect(targetRangeWords(3000.5, 3500)).toBe('3000.5–3500');
  });
  it('one end only reads at least / up to; equal ends read as one number; nothing set is null', () => {
    expect(targetRangeWords(3000, null)).toBe('at least 3000');
    expect(targetRangeWords(null, 2.5)).toBe('up to 2.5');
    expect(targetRangeWords(2.2, 2.2)).toBe('2.2');
    expect(targetRangeWords(null, null)).toBeNull();
  });
});

describe('coachTargetLine', () => {
  it('is "Your coach\'s target: <range> <the kind\'s own units>"', () => {
    expect(coachTargetLine('protein_g_kg_day', 1.6, 2.2)).toBe('Your coach\'s target: 1.6–2.2 g/kg a day');
    expect(coachTargetLine('energy_kcal_day', 2200, 2600)).toBe('Your coach\'s target: 2200–2600 kcal a day');
    expect(coachTargetLine('fluid_ml_day', 3000, null)).toBe('Your coach\'s target: at least 3000 ml a day');
    expect(coachTargetLine('carbohydrate_g_kg_day', null, 6)).toBe('Your coach\'s target: up to 6 g/kg a day');
    expect(coachTargetLine('fat_g_kg_day', 1, 1)).toBe('Your coach\'s target: 1 g/kg a day');
  });
  it('says nothing when no target is set', () => {
    expect(coachTargetLine('energy_kcal_day', null, null)).toBeNull();
  });
  it('the units are the kinds\' own: per-kg for protein, carbohydrate and fat; nothing is ever converted to grams', () => {
    expect(TARGET_UNIT_WORDS).toEqual({
      energy_kcal_day: 'kcal a day', protein_g_kg_day: 'g/kg a day', carbohydrate_g_kg_day: 'g/kg a day', fat_g_kg_day: 'g/kg a day', fluid_ml_day: 'ml a day',
    });
  });
  it('every Numbers box has exactly one target kind beside it, and no two boxes share one', () => {
    expect(Object.keys(NUMBER_BOX_TARGET_KIND).sort()).toEqual([...NUMBER_BOX_KEYS].sort());
    expect(new Set(Object.values(NUMBER_BOX_TARGET_KIND)).size).toBe(NUMBER_BOX_KEYS.length);
  });
});
