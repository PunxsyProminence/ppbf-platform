import { recoveryAgeState } from './parentRecoveryAge';

// A parent's recovery read fails closed on age (App Overwatch, 2026-12-20): allowed only when a date of birth is on file and shows under 18.
// The gym's calendar day is Eastern; 2026-12-21T20:00:00Z is the afternoon of 2026-12-21 there.
const NOW = new Date('2026-12-21T20:00:00Z');

describe('recoveryAgeState', () => {
  test.each([
    ['none on file (null)', null, 'no_date_of_birth'],
    ['none on file (undefined)', undefined, 'no_date_of_birth'],
    ['an empty string', '', 'no_date_of_birth'],
    ['text that is not a date', 'unknown', 'no_date_of_birth'],
    ['a month out of range', '2012-13-01', 'no_date_of_birth'],
    ['a date of birth in the future', '2027-01-01', 'no_date_of_birth'],
    ['born today (age 0)', '2026-12-21', 'under_18'],
    ['a youth', '2012-03-04', 'under_18'],
    ['the day before the 18th birthday', '2008-12-22', 'under_18'],
    ['the 18th birthday itself', '2008-12-21', 'adult'],
    ['an adult', '1990-03-04', 'adult'],
  ] as const)('%s', (_label, dob, expected) => {
    expect(recoveryAgeState(dob, NOW)).toBe(expected);
  });

  test('the birthday turns over at the gym midnight, not the UTC one', () => {
    // 2026-12-22T03:00:00Z is 22:00 on 2026-12-21 in the gym's zone: still the day before this birthday.
    expect(recoveryAgeState('2008-12-22', new Date('2026-12-22T03:00:00Z'))).toBe('under_18');
    expect(recoveryAgeState('2008-12-22', new Date('2026-12-22T05:30:00Z'))).toBe('adult');
  });
});
