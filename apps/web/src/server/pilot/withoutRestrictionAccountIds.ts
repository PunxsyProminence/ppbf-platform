/**
 * A medical restriction's row without the account ids of the staff who kept it (App Overwatch 2026-12-20: explicit key lists, one record family per change, no suffix rule).
 *
 * The four: who recorded the restriction (recorded_by_account_id), who recorded the physician's release (release_recorded_by_account_id), who recorded the call to the LBC
 * (lbc_recorded_by_account_id) and who marked it entered in error (voided_by_account_id). The roles (recorded_by_role, release_recorded_by_role, voided_by_role), the dates, the
 * note and the void reason stay: the screen reads those. No screen reads any of the four ids, so they do not leave the server. Only the response changes: the store still writes
 * and reads all four, and still finds a replayed record by recorded_by_account_id (the idempotency lookup), which is server-side and untouched.
 */
export type RestrictionAccountIdKey =
  | 'recorded_by_account_id'
  | 'release_recorded_by_account_id'
  | 'lbc_recorded_by_account_id'
  | 'voided_by_account_id';

const RESTRICTION_ACCOUNT_ID_KEYS: readonly RestrictionAccountIdKey[] = [
  'recorded_by_account_id',
  'release_recorded_by_account_id',
  'lbc_recorded_by_account_id',
  'voided_by_account_id',
];

export function withoutRestrictionAccountIds<T extends object>(row: T): Omit<T, RestrictionAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of RESTRICTION_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, RestrictionAccountIdKey>;
}
