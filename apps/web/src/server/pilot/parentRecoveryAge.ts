import { ADULT_AGE_YEARS, ageInYears } from '@/src/lib/minorAge';

import { queryOne } from './db';

/**
 * Where the athlete stands for a PARENT'S read (App Overwatch, 2026-12-20): the read is allowed only when a date of birth is ON FILE and shows under 18. A missing or unreadable
 * date of birth is its own answer, never "a youth": the app's isMinor(null) is true for safety limits (missing means minor) and stays so everywhere else, but it does not grant
 * disclosure of a child's own words. 'adult' is 18 on the gym's calendar day or older.
 */
export type RecoveryAgeState = 'under_18' | 'adult' | 'no_date_of_birth';

export function recoveryAgeState(dob: string | null | undefined, now: Date): RecoveryAgeState {
  const age = ageInYears(dob, now);
  // A date of birth in the future is not a date of birth on file: it fails closed like a missing one (lane B, #2940).
  if (age === null || age < 0) return 'no_date_of_birth';
  return age < ADULT_AGE_YEARS ? 'under_18' : 'adult';
}

/** The athlete's age state in this organization, or null when the athlete is not a live row there. One query, on pilot.athletes only: no check-in or log is touched. */
export async function readRecoveryAgeState(
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
): Promise<RecoveryAgeState | null> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
       from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row ? recoveryAgeState(row.dob, now) : null;
}
