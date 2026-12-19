import { parseIntakeAmountsBody } from './athleteIntakeAmounts';

// Pure parts of the intake-amounts module (NUTRI-2 N2-7 part a). The database paths are in athleteIntakeAmountsRoutes.pg.test.ts.
describe('parseIntakeAmountsBody', () => {
  const ok = (body: unknown) => {
    const parsed = parseIntakeAmountsBody(body);
    if (!parsed.ok) throw new Error(`expected ok, got: ${parsed.error}`);
    return parsed;
  };
  const refused = (body: unknown) => {
    const parsed = parseIntakeAmountsBody(body);
    if (parsed.ok) throw new Error('expected a refusal');
    return parsed.error;
  };

  it('keeps what was typed and stores everything left out as null', () => {
    expect(ok({ energy_kcal: 2400, protein_g: 150.5 })).toEqual({
      ok: true,
      correctsAmountId: null,
      values: { energy_kcal: 2400, protein_g: 150.5, carbohydrate_g: null, fat_g: null, fluid_ml: null },
    });
    expect(ok({ fat_g: null, fluid_ml: 0 }).values).toEqual({ energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: 0 });
  });

  it('accepts the bounds and nothing past them', () => {
    expect(ok({ energy_kcal: 20000, protein_g: 2000, carbohydrate_g: 2000, fat_g: 2000, fluid_ml: 20000 }).ok).toBe(true);
    for (const body of [{ energy_kcal: 20001 }, { protein_g: 2000.1 }, { carbohydrate_g: 2001 }, { fat_g: -0.1 }, { fluid_ml: 20001 }, { energy_kcal: -1 }]) {
      expect(refused(body)).toMatch(/must be between 0 and/);
    }
  });

  it('refuses a number with too many places rather than rounding it in silence', () => {
    expect(refused({ energy_kcal: 2400.5 })).toMatch(/whole number/);
    expect(refused({ fluid_ml: 100.2 })).toMatch(/whole number/);
    expect(refused({ protein_g: 10.25 })).toMatch(/one decimal place/);
    expect(ok({ protein_g: 10.3 }).values.protein_g).toBe(10.3);
  });

  it('refuses anything that is not a number: strings, booleans, objects, NaN-likes', () => {
    for (const value of ['2400', true, {}, [], 'abc']) expect(refused({ energy_kcal: value })).toMatch(/must be a number/);
  });

  it('refuses a body that is not an object, and a bad correction id', () => {
    for (const body of [null, 'x', 4, [], undefined]) expect(refused(body)).toMatch(/JSON object/);
    expect(refused({ corrects_amount_id: 12, energy_kcal: 1 })).toMatch(/id of an entry/);
    expect(refused({ corrects_amount_id: '   ', energy_kcal: 1 })).toMatch(/id of an entry/);
  });

  it('refuses a first day with nothing in it, and lets a correction clear every number', () => {
    expect(refused({})).toMatch(/at least one number/);
    expect(refused({ energy_kcal: null, protein_g: null })).toMatch(/at least one number/);
    expect(ok({ corrects_amount_id: ' row-1 ' })).toEqual({
      ok: true,
      correctsAmountId: 'row-1',
      values: { energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null },
    });
  });
});
