import { asOwnPlan } from './useOwnNutritionPlan';

// The athlete's own plan as the card reads it (NUTRI-2 N2-11a step 5): the targets in force and the supervision words, strictly; anything else in the body is ignored, and a target or
// supervision that is not exactly what the route promises refuses the whole read.

const TARGETS = { energy_kcal_day: null, protein_g_kg_day: { value_min: 1.6, value_max: 2.2, set_at: '2026-12-19T10:00:00Z' }, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: { value_min: 3000, value_max: null, set_at: 'x' } };
const body = (over: Record<string, unknown> = {}) => ({ targets: TARGETS, meal_plan: null, sleep_target: null, supervision: null, ...over });

describe('asOwnPlan', () => {
  it('reads the five targets (a number or null at each end) and the supervision words, as stored', () => {
    const plan = asOwnPlan(body({ supervision: { text: 'A coach is on the floor for every round', set_at: 'x' } }));
    expect(plan?.targets.protein_g_kg_day).toEqual({ value_min: 1.6, value_max: 2.2 });
    expect(plan?.targets.fluid_ml_day).toEqual({ value_min: 3000, value_max: null });
    expect(plan?.targets.energy_kcal_day).toBeNull();
    expect(plan?.supervision).toEqual({ text: 'A coach is on the floor for every round' });
  });
  it('no supervision is null', () => {
    expect(asOwnPlan(body())?.supervision).toBeNull();
  });
  it.each([
    ['no body', null],
    ['no targets', { supervision: null }],
    ['no supervision key at all (the route always sends it; a body without it is not the plan, so it is never read as "no supervision set")', { targets: TARGETS }],
    ['a kind missing', { targets: { ...TARGETS, fat_g_kg_day: undefined } }],
    ['a target that is not an object', { targets: { ...TARGETS, energy_kcal_day: 5 } }],
    ['a target value that is text', { targets: { ...TARGETS, energy_kcal_day: { value_min: '2200', value_max: null } } }],
    ['a target value that is not finite', { targets: { ...TARGETS, energy_kcal_day: { value_min: Number.NaN, value_max: null } } }],
    ['supervision that is not words', { targets: TARGETS, supervision: { text: 5 } }],
    ['supervision that is blank', { targets: TARGETS, supervision: { text: '   ' } }],
  ])('refuses the whole read for %s', (_label, payload) => {
    expect(asOwnPlan(payload)).toBeNull();
  });
});
