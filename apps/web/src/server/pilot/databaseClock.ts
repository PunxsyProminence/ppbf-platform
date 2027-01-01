import type { PoolClient } from 'pg';

import { queryOne } from './db';

/**
 * The database's time at this moment, for a read that judges rows the database
 * stamped and expires on its own clock: skew between the application and the
 * database then cannot drop or delay what the read shows. clock_timestamp(),
 * not now(): inside a transaction now() is when it began, which at confirm is
 * before the wait for the athlete's lock.
 */
export async function databaseNow(client?: PoolClient): Promise<Date> {
  const sql = 'select clock_timestamp() as now';
  const row = client
    ? (await client.query<{ now: Date }>(sql)).rows[0]
    : await queryOne<{ now: Date }>(sql);
  return row!.now;
}
