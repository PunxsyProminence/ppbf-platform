/**
 * A bout record's row without the account ids of the staff who kept it (App Overwatch 2026-12-20: explicit key lists, one record family per change, no suffix rule).
 *
 * The four: who recorded the bout (recorded_by_account_id), who marked it entered in error (voided_by_account_id), who answered its restriction question
 * (restriction_answered_by_account_id) and who linked a restriction to it (restriction_linked_by_account_id). The roles (recorded_by_role, voided_by_role), the dates, the void reason and
 * the restriction fields (restriction_issued, restriction_id, restriction_answered_at) stay: the screen reads those. No screen reads any of the four ids, so they do not leave the server.
 * Only the response changes: the store still writes and reads all four.
 */
export type BoutAccountIdKey =
  | 'recorded_by_account_id'
  | 'voided_by_account_id'
  | 'restriction_answered_by_account_id'
  | 'restriction_linked_by_account_id';

const BOUT_ACCOUNT_ID_KEYS: readonly BoutAccountIdKey[] = [
  'recorded_by_account_id',
  'voided_by_account_id',
  'restriction_answered_by_account_id',
  'restriction_linked_by_account_id',
];

export function withoutBoutAccountIds<T extends object>(row: T): Omit<T, BoutAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of BOUT_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, BoutAccountIdKey>;
}
