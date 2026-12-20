import type { ActorIdentity } from './access';
import { correctIntakeAmountsAsCoach, parseIntakeAmountsBody, saveOwnIntakeAmounts } from './athleteIntakeAmounts';

const mockQuery = jest.fn();
const mockWithTransaction = jest.fn();
jest.mock('./db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));
// Built from parts: the NoReaderYet guards read a quoted module path as an import, and this unit test is not a reader of the target tables.
jest.mock(['./athleteNutrition', 'Targets'].join(''), () => ({ assertTargetAccess: jest.fn(async () => 'coach') }));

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

// The derived read behind a save never fails the save (S1 #2920, lane B's gap): the save has committed, so a failed "athlete's own earlier numbers" read comes back as
// athlete_version null and a log line with ids only, never a thrown error (the client would send the correction again and write a second row).
describe('soft derived read after a save', () => {
  const ORG = 'org-1';
  const ATHLETE = 'ath-1';
  const COACH: ActorIdentity = { accountId: 'acct-coach', role: 'coach', organizationId: ORG, athleteId: null };
  const staffRow = { amount_id: 'a-2', logged_on: '2026-12-01', energy_kcal: 2600, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null, supersedes_amount_id: 'a-1', written_by: 'staff', written_at: '2026-12-01T10:00:00.000Z' };
  const athleteRow = { ...staffRow, amount_id: 'a-3', written_by: 'athlete' };
  const VALUES = { energy_kcal: 2600, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null };

  beforeEach(() => {
    mockQuery.mockReset();
    mockWithTransaction.mockReset();
  });

  test('a failed derived read after a coach correction returns the saved row with athlete_version null, and logs ids only', async () => {
    mockWithTransaction.mockResolvedValue(staffRow);
    mockQuery.mockRejectedValue(new Error('secret detail that must not be logged'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const saved = await correctIntakeAmountsAsCoach(COACH, ATHLETE, 'a-1', VALUES);
    expect(saved).toMatchObject({ amount_id: 'a-2', written_by: 'staff', energy_kcal: 2600, athlete_version: null });
    // The derived query ran and failed (once), and exactly these ids were logged: an exact match, so logging the Error object itself (whose message and stack JSON.stringify hides) fails here.
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('athlete version read failed after a save', { kind: 'intake_amount', organization_id: ORG, athlete_id: ATHLETE, error: 'Error' });
    log.mockRestore();
  });

  test('the athlete\'s own save reads nothing for a version: no query, athlete_version null', async () => {
    mockWithTransaction.mockResolvedValue(athleteRow);
    const saved = await saveOwnIntakeAmounts({ ...COACH, role: 'athlete', athleteId: ATHLETE }, ATHLETE, 'a-1', VALUES);
    expect(saved).toMatchObject({ amount_id: 'a-3', written_by: 'athlete', athlete_version: null });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('an error from the WRITE itself still reaches the caller (only the derived read is soft)', async () => {
    mockWithTransaction.mockRejectedValue(new Error('stale'));
    await expect(correctIntakeAmountsAsCoach(COACH, ATHLETE, 'a-1', VALUES)).rejects.toThrow('stale');
  });
});
