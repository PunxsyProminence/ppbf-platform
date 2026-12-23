import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, types as pgTypes, type PoolClient, type QueryResultRow } from 'pg';

// A `date` column is a calendar day, not an instant. node-postgres parses one
// into a JS Date at the SERVER's local midnight, and serializing that to JSON
// converts it to UTC -- which moves the day backwards for any server east of
// UTC. A date of birth read on one host and written back from another would
// silently walk. Handing the string through unchanged keeps a calendar day a
// calendar day. 1082 is DATE; timestamps are untouched.
pgTypes.setTypeParser(1082, (value: string) => value);

import { getAzurePostgresConnectionString } from './env';

let pool: Pool | null = null;

export interface SslOverride {
  nodeEnv?: string;
  disableSslFlag?: string;
  offlineRuntimeFlag?: string;
  connectionString?: string;
}

export function isLoopbackPostgresConnectionString(value: string | undefined): boolean {
  if (!value) return false;

  try {
    const url = new URL(value);
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
      return false;
    }

    const host = url.hostname
      .replace(/^\[/, '')
      .replace(/\]$/, '')
      .toLowerCase();

    if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') {
      return true;
    }

    const parts = host.split('.');
    if (parts.length !== 4) return false;

    if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)) {
      return false;
    }

    return Number(parts[0]) === 127;
  } catch {
    return false;
  }
}

// Azure Postgres always requires TLS in production and staging. The only
// opt-outs are: (1) NODE_ENV=test AND the explicit disable flag, so a stray
// PPBF_POSTGRES_DISABLE_SSL=true can never downgrade a real deploy, which
// never runs with NODE_ENV=test; (2) the local offline launcher, which is
// NODE_ENV=development AND PPBF_OFFLINE_RUNTIME=true and owns a loopback
// embedded database. The offline flag alone cannot disable TLS in
// production or staging. Accepts an injected override so this is directly
// unit-testable without mutating global process.env.
export function resolveSslConfig(override: SslOverride = {}): { rejectUnauthorized: boolean } | false {
  const nodeEnv = override.nodeEnv ?? process.env.NODE_ENV;
  const disableSslFlag = override.disableSslFlag ?? process.env.PPBF_POSTGRES_DISABLE_SSL;
  const offlineRuntimeFlag = override.offlineRuntimeFlag ?? process.env.PPBF_OFFLINE_RUNTIME;
  const connectionString = override.connectionString ?? process.env.AZURE_POSTGRES_CONNECTION_STRING;

  if (offlineRuntimeFlag === 'true' && nodeEnv === 'development' && isLoopbackPostgresConnectionString(connectionString)) {
    return false;
  }

  if (nodeEnv === 'test' && disableSslFlag === 'true') {
    return false;
  }

  return { rejectUnauthorized: true };
}

// A Postgres SQLSTATE is always exactly 5 uppercase ASCII letters/digits
// (e.g. '57P01', '08006'). Anything else -- lowercase, oversized, containing
// whitespace/control characters, or simply not a string -- is rejected
// outright rather than logged, since a driver/library could in principle
// stuff an arbitrary string into an error's `code` property.
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

export function sanitizedSqlState(rawCode: unknown): string | undefined {
  return typeof rawCode === 'string' && SQLSTATE_PATTERN.test(rawCode) ? rawCode : undefined;
}

// Bounded, sanitized log payload for an idle-connection pool error. Never
// includes the client object, connection parameters/string, credentials,
// query text/parameters, socket internals, or the original error message --
// only a fixed event name, a validated Postgres SQLSTATE code (if the driver
// supplied a well-formed one), and a static, non-derived message.
export function sanitizedPoolErrorLog(error: unknown): { event: string; code?: string; message: string } {
  const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
  const code = sanitizedSqlState(rawCode);

  return {
    event: 'pilot-db-pool-error',
    ...(code ? { code } : {}),
    message: 'Idle database connection encountered an error and was discarded from the pool.',
  };
}

function createPool(options: { max: number; connectionTimeoutMillis?: number }): Pool {
  const connectionString = getAzurePostgresConnectionString();
  const created = new Pool({
    connectionString,
    ssl: resolveSslConfig({ connectionString }),
    ...options,
  });
  // pg's Pool re-emits errors from idle clients (e.g. the server closing a
  // connection, a network blip). Without a listener here, that becomes an
  // unhandled 'error' event and crashes the entire process -- registering
  // one just logs a sanitized summary, since query()/withTransaction()
  // already surface the failure to whichever caller was using that
  // connection.
  created.on('error', (error) => {
    console.error(sanitizedPoolErrorLog(error));
  });
  return created;
}

function getPool(): Pool {
  if (!pool) {
    pool = createPool({ max: 10 });
  }

  return pool;
}

type Read = (text: string, params: unknown[]) => Promise<QueryResultRow[]>;
const readsOn = new AsyncLocalStorage<Read>();

/**
 * Runs `fn` with every query() / queryOne() inside it sent to `client`, one at
 * a time, instead of to the pool. For a re-read inside a transaction that
 * already holds its one connection: asking the pool for more can deadlock it.
 * Returns only when nothing is left running on the client.
 */
export async function readOnClient<T>(client: PoolClient, fn: () => Promise<T>): Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  let closed = false;
  const read: Read = (text, params) => {
    if (closed) return Promise.reject(new Error('READ_ON_CLIENT_CLOSED'));
    const rows = tail.then(async () => (await client.query(text, params)).rows);
    tail = rows.catch(() => undefined);
    return rows;
  };
  try {
    return await readsOn.run(read, fn);
  } finally {
    closed = true;
    await tail;
  }
}

// A second connection taken inside a readOnClient scope would run its query()
// calls on the outer client, and can deadlock the pool. Refused outright.
function refuseInsideReadOnClient(): void {
  if (readsOn.getStore()) throw new Error('CONNECTION_INSIDE_READ_ON_CLIENT');
}

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const onClient = readsOn.getStore();
  if (onClient) return await onClient(text, params) as T[];
  const client = await getPool().connect();
  try {
    const result = await client.query<T>(text, params);
    return result.rows;
  } finally {
    client.release();
  }
}

export async function queryOne<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

// Closes the connection pool, if one was ever created. Not used by the
// running application (the pool lives for the process lifetime), but lets
// tests that stand up a disposable database shut it down cleanly instead of
// leaving an idle connection open when the test database itself goes away.
export async function closePool(): Promise<void> {
  const open = [pool, deadlinePool];
  pool = null;
  deadlinePool = null;
  await Promise.all(open.map((current) => current?.end()));
}

// Borrows one pooled connection WITHOUT wrapping it in a transaction, and
// always releases it. For callers that manage their own BEGIN/COMMIT (the
// durable rate limiter takes `for update` locks inside its own transaction)
// or that genuinely want autocommit. Prefer withTransaction when you want
// all-or-nothing; this exists so such callers do not have to open a fresh
// pg Client and pay a TCP+TLS handshake per call.
export async function withPoolClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  refuseInsideReadOnClient();
  const client = await getPool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// Runs `fn` inside a single BEGIN/COMMIT transaction on one connection.
// Any thrown error rolls the transaction back before rethrowing, so callers
// that pair a sensitive mutation with a dependent side effect (e.g. changing
// a credential and revoking sessions) can never commit only one half.
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  refuseInsideReadOnClient();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failures (e.g. connection already broken) -- the
      // original error is what the caller needs to see.
    }
    throw error;
  } finally {
    client.release();
  }
}

/*
 * THE POOL BEHIND withDeadlineTransaction, AND NOTHING ELSE. The shared pool
 * sets no connectionTimeoutMillis, so a request for one of its connections
 * waits in the queue however long it takes, and a connect that stalls holds a
 * slot. pg-pool 3.14 (index.js, `connect` and `newClient`) does both bounds
 * when the option is set: a queued request is removed from `_pendingQueue` and
 * refused, and a connection still being opened has its socket destroyed. The
 * option is per pool, so it lives on a small pool of its own and no other
 * caller's behaviour changes.
 */
export const DEADLINE_POOL_MAX = 2;
export const DEADLINE_POOL_CONNECT_TIMEOUT_MS = 1000;
let deadlinePool: Pool | null = null;

export function getDeadlinePool(): Pool {
  if (!deadlinePool) {
    deadlinePool = createPool({ max: DEADLINE_POOL_MAX, connectionTimeoutMillis: DEADLINE_POOL_CONNECT_TIMEOUT_MS });
  }
  return deadlinePool;
}

/**
 * A READ-ONLY transaction that costs its caller at most `deadlineMs`, for a
 * read a caller would rather go without than wait for (the name on the session
 * bar). The database refuses a write in it.
 *
 * Giving up leaves no work behind. It asks its own small pool, whose requests
 * expire. A connection that still arrives late is put straight back with no
 * BEGIN; one held at the deadline, or whose ROLLBACK fails, is discarded. A
 * discarded connection does not stop its statement on the server, so the
 * statement and lock timeouts are set here, never left to the caller, who may
 * only ask for shorter ones.
 */
export async function withDeadlineTransaction<T>(
  deadlineMs: number,
  fn: (client: PoolClient) => Promise<T>,
  limits: { statementTimeoutMs?: number; lockTimeoutMs?: number } = {},
): Promise<T> {
  refuseInsideReadOnClient();
  const bounded = (ms: number | undefined) => Math.max(1, Math.floor(Math.min(ms ?? deadlineMs, deadlineMs)));
  let expired = false;
  let held: PoolClient | null = null;
  const release = (discard: boolean) => {
    const client = held;
    held = null;
    client?.release(discard);
  };
  const work = async (): Promise<T> => {
    const client = await getDeadlinePool().connect();
    if (expired) {
      client.release();
      throw new Error('DATABASE_DEADLINE');
    }
    held = client;
    let discard = true;
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`set local statement_timeout = '${bounded(limits.statementTimeoutMs)}ms'`);
      await client.query(`set local lock_timeout = '${bounded(limits.lockTimeoutMs)}ms'`);
      const result = await fn(client);
      await client.query('COMMIT');
      discard = false;
      return result;
    } catch (error) {
      if (!expired) {
        try {
          await client.query('ROLLBACK');
          discard = false;
        } catch {
          // Cannot be cleaned up, so it is discarded below.
        }
      }
      throw error;
    } finally {
      release(discard);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      release(true);
      reject(new Error('DATABASE_DEADLINE'));
    }, deadlineMs);
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
