/**
 * A coach route's row without the account ids of who wrote it (App Overwatch 2026-12-20: "strip the ids in each route's response mapper after the name is built").
 *
 * The screens print the writer's NAME (set_by_name, confirmed_by_name, ended_by_name) and the role (set_by_role stays); none reads the account id, so it does not
 * leave the server. Call it AFTER the name is built from the id: the name needs the id, the response does not. It removes exactly these three keys and nothing else
 * (a record's own columns such as voided_by_account_id are stripped only where a route says so: withoutSparringAccountIds below). Module row types are unchanged; only what a route sends is.
 */
export type WriterAccountIdKey = 'set_by_account_id' | 'ended_by_account_id' | 'confirmed_by_account_id';

const WRITER_ACCOUNT_ID_KEYS: readonly WriterAccountIdKey[] = ['set_by_account_id', 'ended_by_account_id', 'confirmed_by_account_id'];

export function withoutWriterAccountIds<T extends object>(row: T): Omit<T, WriterAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of WRITER_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, WriterAccountIdKey>;
}

/**
 * A sparring-exposure row without the two account ids a screen never reads (App Overwatch 2026-12-20): who voided the entry (voided_by_account_id; voided_by_role, voided_at and
 * void_reason stay) and which coach supervised it (supervising_coach_account_id). Only the response is changed: the module still writes and filters on both columns.
 */
export type SparringAccountIdKey = 'voided_by_account_id' | 'supervising_coach_account_id';

const SPARRING_ACCOUNT_ID_KEYS: readonly SparringAccountIdKey[] = ['voided_by_account_id', 'supervising_coach_account_id'];

export function withoutSparringAccountIds<T extends object>(row: T): Omit<T, SparringAccountIdKey> {
  const copy = { ...(row as Record<string, unknown>) };
  for (const key of SPARRING_ACCOUNT_ID_KEYS) delete copy[key];
  return copy as Omit<T, SparringAccountIdKey>;
}
