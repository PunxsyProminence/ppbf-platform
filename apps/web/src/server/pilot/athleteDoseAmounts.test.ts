import { parseDoseAmountBody } from './athleteDoseAmounts';

// Pure parts of the dose-amounts module (NUTRI-2 N2-7 part b). The database paths are in athleteDoseAmountsRoutes.pg.test.ts.
describe('parseDoseAmountBody', () => {
  const ok = (body: unknown) => {
    const parsed = parseDoseAmountBody(body);
    if (!parsed.ok) throw new Error(`expected ok, got: ${parsed.error}`);
    return parsed;
  };
  const refused = (body: unknown) => {
    const parsed = parseDoseAmountBody(body);
    if (parsed.ok) throw new Error('expected a refusal');
    return parsed.error;
  };
  const base = { use_id: ' use-1 ', amount: 5, unit: 'g', per: 'day', split: false };

  it('keeps the whole dose as typed and trims the entry id', () => {
    expect(ok(base)).toEqual({ ok: true, useId: 'use-1', values: { amount: 5, unit: 'g', per: 'day', split: false } });
    expect(ok({ ...base, amount: 0.2, unit: 'g_per_kg', per: 'dose', split: true }).values).toEqual({ amount: 0.2, unit: 'g_per_kg', per: 'dose', split: true });
  });

  it('accepts every unit and both pers, and the bounds themselves', () => {
    for (const unit of ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg']) expect(ok({ ...base, unit }).ok).toBe(true);
    for (const per of ['dose', 'day']) expect(ok({ ...base, per }).ok).toBe(true);
    expect(ok({ ...base, amount: 0 }).ok).toBe(true);
    expect(ok({ ...base, amount: 100000 }).ok).toBe(true);
    expect(ok({ ...base, amount: 3.141 }).values.amount).toBe(3.141);
  });

  it('refuses a missing or mistyped field, one at a time', () => {
    for (const key of ['use_id', 'amount', 'unit', 'per', 'split']) {
      const body: Record<string, unknown> = { ...base };
      delete body[key];
      expect({ key, error: typeof refused(body) }).toEqual({ key, error: 'string' });
    }
    expect(refused({ ...base, amount: '5' })).toMatch(/must be a number/);
    expect(refused({ ...base, amount: 100000.001 })).toMatch(/between 0 and/);
    expect(refused({ ...base, amount: -0.001 })).toMatch(/between 0 and/);
    expect(refused({ ...base, amount: 1.2345 })).toMatch(/three decimal/);
    expect(refused({ ...base, unit: 'kg' })).toMatch(/unit must be one of/);
    expect(refused({ ...base, per: 'week' })).toMatch(/per must be one of/);
    expect(refused({ ...base, split: 'yes' })).toMatch(/true or false/);
    expect(refused({ ...base, use_id: 12 })).toMatch(/id of a supplement entry/);
    expect(refused({ ...base, use_id: '   ' })).toMatch(/id of a supplement entry/);
  });

  it('refuses a body that is not an object', () => {
    for (const body of [null, 'x', 4, [], undefined]) expect(refused(body)).toMatch(/JSON object/);
  });
});
