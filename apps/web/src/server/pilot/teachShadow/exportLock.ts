import type { PoolClient } from 'pg';

/**
 * THE ONE PER-GYM LOCK an export and a hold-out share (11F-F2; SHADOWFIX-1 PR b).
 *
 * The key is (hashtext(this namespace), hashtext(organization id)), the
 * two-int form consentSetLock.ts uses, so one gym never blocks another.
 * Transaction-scoped (pg_*_xact_lock): it ends with the transaction that took
 * it, commit or rollback, and can never be left behind on a pooled connection.
 *
 * - The export (training-exports route) TRIES it and never waits: held by
 *   anyone, the export is refused (409) and writes nothing.
 * - A hold-out (calibration/gold.ts holdOutBoxerGroup) TAKES it before its
 *   first write and WAITS for a running export, so a boxer held out cannot
 *   land in the training part of an export that is being written.
 * Neither waits on the other while holding it, so no deadlock runs through it.
 *
 * NOT A COMPLETE GUARANTEE (App build lane, GO on #2746). The export runs
 * REPEATABLE READ, and its snapshot is taken at the start of the statement
 * that tries this lock. A hold-out that commits between that snapshot and the
 * lock being granted lets the export take the lock without seeing the
 * hold-out, so that boxer can still be split train or validation. The window
 * is one statement long and this lock does not close it. The export list
 * covers it: such an export carries a held-out boxer in train or validation,
 * so its "held out since" mark (trainingExport.ts listTrainingExports) reads
 * Yes.
 */
export const TRAINING_EXPORT_LOCK_NAMESPACE = 'pilot.teach_training_export';

/** The export's form: true when this transaction now holds the gym's lock, false when someone else does. */
export async function tryTakeTrainingExportLock(client: Pick<PoolClient, 'query'>, organizationId: string): Promise<boolean> {
  const result = await client.query<{ locked: boolean }>(
    'select pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) as locked',
    [TRAINING_EXPORT_LOCK_NAMESPACE, organizationId],
  );
  return result.rows[0]?.locked === true;
}

/** The hold-out's form: waits until the gym's lock is free, then holds it to the end of this transaction. */
export async function takeTrainingExportLock(client: Pick<PoolClient, 'query'>, organizationId: string): Promise<void> {
  await client.query('select pg_advisory_xact_lock(hashtext($1), hashtext($2))', [TRAINING_EXPORT_LOCK_NAMESPACE, organizationId]);
}
