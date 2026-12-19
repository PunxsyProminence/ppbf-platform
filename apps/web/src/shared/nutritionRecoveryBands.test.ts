import {
  ADULT_SLEEP_BASIS_WORDS,
  average,
  countUsable,
  defaultSleepBand,
  NO_SLEEP_TARGET_LINE,
  positionInBand,
  recoveryLabel,
  resolveSleepBand,
  sleepWarning,
  type RecoveryInput,
} from './nutritionRecoveryBands';

// 2026-12-19, noon in New York.
const NOW = new Date('2026-12-19T17:00:00Z');
const dobForAge = (years: number) => `${2026 - years}-06-15`;

describe('the default sleep band follows the plan by age on the gym day', () => {
  it('13 to 17 is 8-10 hours from the pinned value, with its source keys', () => {
    for (const age of [13, 15, 17]) {
      const result = defaultSleepBand(dobForAge(age), NOW);
      expect(result).toMatchObject({ status: 'band', gaps: [], band: { low: 8, high: 10, origin: 'default', sourceKey: 'S1, S2, S4' } });
    }
  });

  it('an adult is 8-10 hours worded "Long Road, during heavy training", with the consensus shown beside; over 60 the gap is stated', () => {
    expect(defaultSleepBand(dobForAge(30), NOW)).toMatchObject({
      status: 'band', gaps: [], band: { low: 8, high: 10, sourceKey: 'S4', shownBeside: ['S3'], basisWords: ADULT_SLEEP_BASIS_WORDS },
    });
    expect(defaultSleepBand(dobForAge(60), NOW)).toMatchObject({ gaps: [] });
    expect(defaultSleepBand(dobForAge(61), NOW)).toMatchObject({ status: 'band', gaps: ['adult_consensus_covers_18_to_60_only'] });
  });

  it('under 8, 8 to 12 and no date of birth ask the coach: no band is picked', () => {
    expect(defaultSleepBand(dobForAge(7), NOW)).toEqual({ status: 'ask_coach', reason: 'under_8', shownBeside: ['S1', 'S2'] });
    for (const age of [8, 10, 12]) expect(defaultSleepBand(dobForAge(age), NOW)).toMatchObject({ status: 'ask_coach', reason: 'age_8_to_12_waits_on_question_2' });
    // A date of birth in the future is as unusable as none.
    expect(defaultSleepBand('2027-01-01', NOW)).toEqual({ status: 'ask_coach', reason: 'no_date_of_birth', shownBeside: [] });
    for (const dob of [null, undefined, '', 'not a date', '2012-13-45']) expect(defaultSleepBand(dob, NOW)).toEqual({ status: 'ask_coach', reason: 'no_date_of_birth', shownBeside: [] });
  });

  it('changes bands on the birthday by the gym\'s day, not the UTC date', () => {
    // Born 2013-12-20: 12 on 2026-12-19, 13 from 2026-12-20 in New York. 2026-12-20T01:00Z is still the 19th there.
    expect(defaultSleepBand('2013-12-20', new Date('2026-12-20T01:00:00Z'))).toMatchObject({ status: 'ask_coach' });
    expect(defaultSleepBand('2013-12-20', new Date('2026-12-20T06:00:00Z'))).toMatchObject({ status: 'band' });
    // Born 2008-12-20: 17 until the 20th, an adult from the 20th (the adult words appear).
    expect(defaultSleepBand('2008-12-20', new Date('2026-12-20T01:00:00Z'))).toMatchObject({ band: { basisWords: expect.stringContaining('AASM') } });
    expect(defaultSleepBand('2008-12-20', new Date('2026-12-20T06:00:00Z'))).toMatchObject({ band: { basisWords: ADULT_SLEEP_BASIS_WORDS } });
  });
});

describe('a coach\'s band wins, then the default, then ask the coach', () => {
  it('uses the coach band for any age, including ages that have no default', () => {
    for (const dob of [dobForAge(5), dobForAge(10), null, dobForAge(40)]) {
      expect(resolveSleepBand({ min: 9, max: 11 }, dob, NOW)).toMatchObject({ status: 'band', band: { low: 9, high: 11, origin: 'coach', sourceKey: 'coach' } });
    }
  });
  it('falls back to the default, and to the words "No sleep target set: ask the coach"', () => {
    expect(resolveSleepBand(null, dobForAge(15), NOW)).toMatchObject({ status: 'band', band: { origin: 'default' } });
    expect(resolveSleepBand(null, dobForAge(10), NOW)).toMatchObject({ status: 'ask_coach', line: NO_SLEEP_TARGET_LINE });
    expect(resolveSleepBand(null, null, NOW)).toMatchObject({ status: 'ask_coach', reason: 'no_date_of_birth' });
  });
  it('refuses a coach band that is not a real range, so the caller maps a cleared target to null', () => {
    expect(() => resolveSleepBand({ min: null, max: null } as unknown as { min: number; max: number }, dobForAge(15), NOW)).toThrow(RangeError);
    for (const bad of [{ min: 10, max: 8 }, { min: -1, max: 8 }, { min: 8, max: 25 }, { min: Number.NaN, max: 9 }, { min: 8, max: Number.POSITIVE_INFINITY }]) {
      expect(() => resolveSleepBand(bad, dobForAge(15), NOW)).toThrow(RangeError);
    }
  });
});

describe('averages and positions', () => {
  it('averages the usable numbers and counts them; unreadable values are left out, never zero', () => {
    expect(average([7, 8, 9])).toBe(8);
    expect(average([])).toBeNull();
    expect(average([Number.NaN, -1, Number.POSITIVE_INFINITY])).toBeNull();
    expect(average([6, Number.NaN, 8])).toBe(7);
    expect(average([0, 8])).toBe(4);
    expect(countUsable([6, Number.NaN, 8, -2, 0])).toBe(3);
  });
  it('puts an edge value inside the band, and gives NaN no position', () => {
    const band = { low: 8, high: 10 };
    expect(positionInBand(7.99, band)).toBe('below');
    expect(positionInBand(8, band)).toBe('inside');
    expect(positionInBand(10, band)).toBe('inside');
    expect(positionInBand(10.01, band)).toBe('above');
    expect(positionInBand(Number.NaN, band)).toBeNull();
  });
});

describe('the sleep warning is off until a coach sets a minimum, and only fires below the low end', () => {
  const band = { low: 8, high: 10 };
  it('is off for no minimum, a zero, a fraction or a negative: a single night never warns', () => {
    for (const minCheckIns of [null, 0, -1, 2.5, Number.NaN]) expect(sleepWarning({ hours: [4], band, minCheckIns })).toEqual({ status: 'off' });
  });
  it('says no band, no data and not enough check-ins instead of inside', () => {
    expect(sleepWarning({ hours: [6, 6, 6], band: null, minCheckIns: 3 })).toEqual({ status: 'no_band' });
    expect(sleepWarning({ hours: [], band, minCheckIns: 3 })).toEqual({ status: 'no_data' });
    expect(sleepWarning({ hours: [Number.NaN], band, minCheckIns: 1 })).toEqual({ status: 'no_data' });
    expect(sleepWarning({ hours: [6, 6], band, minCheckIns: 3 })).toEqual({ status: 'not_enough_check_ins', have: 2, need: 3 });
  });
  it('warns when the average is below the low end with enough check-ins, and not on the edge or above', () => {
    expect(sleepWarning({ hours: [6, 7, 7.5], band, minCheckIns: 3 })).toMatchObject({ status: 'below', low: 8 });
    expect(sleepWarning({ hours: [8, 8, 8], band, minCheckIns: 3 })).toMatchObject({ status: 'inside' });
    expect(sleepWarning({ hours: [7, 9], band, minCheckIns: 2 })).toMatchObject({ status: 'inside', average: 8 });
    expect(sleepWarning({ hours: [11, 12, 12], band, minCheckIns: 3 })).toMatchObject({ status: 'inside' });
  });
});

describe('the recovery label never shows unknown as clear', () => {
  const input = (name: string, over: Partial<RecoveryInput> = {}): RecoveryInput => ({ name, on: true, hasData: true, outside: false, ...over });
  it('Not set up: no input is on (or there are none)', () => {
    expect(recoveryLabel([])).toEqual({ kind: 'not_set_up', text: 'Not set up', inputs: [], missing: [] });
    expect(recoveryLabel([input('Sleep', { on: false }), input('Fatigue', { on: false, outside: true })]).kind).toBe('not_set_up');
  });
  it('Not enough data: an input that is on has no data, and none known is outside', () => {
    expect(recoveryLabel([input('Sleep'), input('Fatigue', { hasData: false })])).toEqual({ kind: 'not_enough_data', text: 'Not enough data', inputs: ['Fatigue'], missing: ['Fatigue'] });
    // An "outside" flag without data is not trusted.
    expect(recoveryLabel([input('Sleep', { hasData: false, outside: true })]).kind).toBe('not_enough_data');
  });
  it('Check first names every input outside its band, even when another has no data yet', () => {
    expect(recoveryLabel([input('Sleep', { outside: true }), input('Fatigue')])).toEqual({ kind: 'check_first', text: 'Check first: Sleep', inputs: ['Sleep'], missing: [] });
    expect(recoveryLabel([input('Sleep', { outside: true }), input('Soreness', { outside: true }), input('Fatigue', { hasData: false })]))
      .toEqual({ kind: 'check_first', text: 'Check first: Sleep, Soreness', inputs: ['Sleep', 'Soreness'], missing: ['Fatigue'] });
  });
  it('a known problem never hides an unknown: Check first still lists the inputs with no data', () => {
    const label = recoveryLabel([input('Sleep', { outside: true }), input('Fatigue', { hasData: false }), input('Soreness', { on: false, hasData: false })]);
    expect(label).toMatchObject({ kind: 'check_first', missing: ['Fatigue'] });
  });
  it('Ready needs at least one input on, data for every input that is on, and all inside', () => {
    expect(recoveryLabel([input('Sleep'), input('Fatigue'), input('Soreness', { on: false })])).toEqual({ kind: 'ready', text: 'Ready', inputs: [], missing: [] });
    expect(recoveryLabel([input('Sleep')]).kind).toBe('ready');
  });
  it('names no condition', () => {
    for (const label of [recoveryLabel([]), recoveryLabel([input('Sleep', { outside: true })]), recoveryLabel([input('Sleep', { hasData: false })]), recoveryLabel([input('Sleep')])]) {
      expect(label.text).not.toMatch(/dehydrat|REDs|disorder|overtrain|injur|ill/i);
    }
  });
});
