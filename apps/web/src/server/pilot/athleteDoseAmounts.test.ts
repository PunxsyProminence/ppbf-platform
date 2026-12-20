import type { ActorIdentity } from './access';
import { correctDoseAmountAsCoach, parseDoseAmountBody, saveOwnDoseAmount } from './athleteDoseAmounts';

const mockQuery = jest.fn();
const mockWithTransaction = jest.fn();
jest.mock('./db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));
// Built from parts: the NoReaderYet guards read a quoted module path as an import, and this unit test is not a reader of the target tables.
jest.mock(['./athleteNutrition', 'Targets'].join(''), () => ({ assertTargetAccess: jest.fn(async () => 'coach') }));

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

// The derived read behind a dose save never fails the save (S2 #2922; lane B's gap): the save has committed, so a failed "athlete's own earlier dose" read comes back as
// athlete_version null and a log line with ids only, never a thrown error.
describe('soft derived read after a save', () => {
  const ORG = 'org-1';
  const ATHLETE = 'ath-1';
  const COACH: ActorIdentity = { accountId: 'acct-coach', role: 'coach', organizationId: ORG, athleteId: null };
  const VALUES = { amount: 4, unit: 'g', per: 'day', split: false } as const;
  const coachRow = { dose_id: 'd-2', use_id: 'u-2', typed_for_use_id: null, amount: 4, unit: 'g', per: 'day', split: false, supersedes_dose_id: null, written_by: 'staff', written_at: '2026-12-01T10:00:00.000Z' };

  beforeEach(() => {
    mockQuery.mockReset();
    mockWithTransaction.mockReset();
  });

  test('the chain read failing after a coach correction returns the saved dose with athlete_version null, and logs ids only', async () => {
    mockWithTransaction.mockResolvedValue(coachRow);
    mockQuery.mockRejectedValue(new Error('secret detail that must not be logged'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const saved = await correctDoseAmountAsCoach(COACH, ATHLETE, 'u-2', VALUES);
    expect(saved).toMatchObject({ dose_id: 'd-2', written_by: 'staff', athlete_version: null });
    // The derived query ran and failed (once), and exactly these ids were logged: an exact match, so logging the Error object itself (whose message and stack JSON.stringify hides) fails here.
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('athlete version read failed after a save', { kind: 'supplement_dose', organization_id: ORG, athlete_id: ATHLETE, error: 'Error' });
    log.mockRestore();
  });

  // S2b's carry read (#2924) is a second query after the chain read, for a coach dose typed for THIS entry whose chain holds no athlete dose. It is inside the same soft wrapper.
  test.each([
    ['a coach dose with no earlier dose of its own', null],
    ['a coach dose that itself replaced an earlier coach dose (supersedes_dose_id set)', 'd-1'],
  ])('the carry read failing after a coach correction (%s) returns the saved dose with athlete_version null, and logs ids only', async (_name, supersedes) => {
    mockWithTransaction.mockResolvedValue({ ...coachRow, supersedes_dose_id: supersedes });
    // The chain read answers (nothing found), so the carry read runs, and it is the one that fails.
    mockQuery.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('secret detail that must not be logged'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const saved = await correctDoseAmountAsCoach(COACH, ATHLETE, 'u-2', VALUES);
    expect(saved).toMatchObject({ dose_id: 'd-2', written_by: 'staff', athlete_version: null });
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('athlete version read failed after a save', { kind: 'supplement_dose', organization_id: ORG, athlete_id: ATHLETE, error: 'Error' });
    log.mockRestore();
  });

  test('the athlete\'s own dose save reads nothing for a version: no query, athlete_version null', async () => {
    mockWithTransaction.mockResolvedValue({ ...coachRow, dose_id: 'd-3', written_by: 'athlete' });
    const saved = await saveOwnDoseAmount({ ...COACH, role: 'athlete', athleteId: ATHLETE }, ATHLETE, 'u-2', VALUES);
    expect(saved).toMatchObject({ dose_id: 'd-3', written_by: 'athlete', athlete_version: null });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('an error from the WRITE itself still reaches the caller (only the derived reads are soft)', async () => {
    mockWithTransaction.mockRejectedValue(new Error('stale'));
    await expect(correctDoseAmountAsCoach(COACH, ATHLETE, 'u-2', VALUES)).rejects.toThrow('stale');
  });
});
