/**
 * A health or safety record's row without the account ids of the staff who kept it (App Overwatch 2026-12-20: explicit key lists, one record family per change, no suffix rule:
 * "a key a screen later needs would vanish silently").
 *
 * For the athlete physicals row: who recorded it (recorded_by_account_id), who rescinded the clearance (rescinded_by_account_id) and who marked it entered in error
 * (voided_by_account_id). The roles (recorded_by_role, voided_by_role), the dates and the void reason stay: the screen reads those. No screen reads any of the three ids, so they do
 * not leave the server. Only the response changes: the store still writes and reads all three. Other records (bouts, incidents) get their own lists, in their own changes.
 */
export type RecordKeeperAccountIdKey = 'recorded_by_account_id' | 'rescinded_by_account_id' | 'voided_by_account_id';

const RECORD_KEEPER_ACCOUNT_ID_KEYS: readonly RecordKeeperAccountIdKey[] = ['recorded_by_account_id', 'rescinded_by_account_id', 'voided_by_account_id'];

export function withoutRecordKeeperAccountIds<T extends object>(row: T): Omit<T, RecordKeeperAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of RECORD_KEEPER_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, RecordKeeperAccountIdKey>;
}
