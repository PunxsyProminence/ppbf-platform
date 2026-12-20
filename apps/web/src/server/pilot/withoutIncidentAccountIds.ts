/**
 * A sparring incident's row without the account ids of the staff who kept it (App Overwatch 2026-12-20: explicit key lists, one record family per change, no suffix rule).
 *
 * The six: who recorded the incident (recorded_by_account_id), who marked it entered in error (voided_by_account_id), and who recorded each later step: the time lost
 * (time_loss_recorded_by_account_id), the return (return_recorded_by_account_id), the follow-up (follow_up_recorded_by_account_id) and the USAB report
 * (usab_report_recorded_by_account_id). The roles (recorded_by_role, voided_by_role), the dates, the notes and the void reason stay: the screen reads those. No screen reads any of the
 * six ids, so they do not leave the server. Only the response changes: the store still writes and reads all six.
 */
export type IncidentAccountIdKey =
  | 'recorded_by_account_id'
  | 'voided_by_account_id'
  | 'time_loss_recorded_by_account_id'
  | 'return_recorded_by_account_id'
  | 'follow_up_recorded_by_account_id'
  | 'usab_report_recorded_by_account_id';

const INCIDENT_ACCOUNT_ID_KEYS: readonly IncidentAccountIdKey[] = [
  'recorded_by_account_id',
  'voided_by_account_id',
  'time_loss_recorded_by_account_id',
  'return_recorded_by_account_id',
  'follow_up_recorded_by_account_id',
  'usab_report_recorded_by_account_id',
];

export function withoutIncidentAccountIds<T extends object>(row: T): Omit<T, IncidentAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of INCIDENT_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, IncidentAccountIdKey>;
}
