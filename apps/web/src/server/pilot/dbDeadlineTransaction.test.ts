// withDeadlineTransaction: what becomes of the connection. The same limits on a
// real pool are proved in sessionDisplayName.pg.test.ts.
import { Pool } from 'pg';

import {
  DEADLINE_POOL_CONNECT_TIMEOUT_MS,
  DEADLINE_POOL_MAX,
  closePool,
  withDeadlineTransaction,
  withPoolClient,
} from './db';

const mockConnect = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ connect: mockConnect, on: jest.fn(), end: jest.fn() })),
  types: { setTypeParser: jest.fn() },
}));

function fakeClient(fail: string[] = []) {
  return {
    query: jest.fn(async (sql: string) => {
      if (fail.includes(sql)) throw new Error(`failed: ${sql}`);
      return { rows: [] };
    }),
    release: jest.fn(),
  };
}

const said = (client: ReturnType<typeof fakeClient>) => client.query.mock.calls.map((call) => call[0]);
// What a 1000ms transaction says before the caller's work.
const OPENING = ['BEGIN READ ONLY', "set local statement_timeout = '1000ms'", "set local lock_timeout = '1000ms'"];

beforeAll(() => {
  process.env.AZURE_POSTGRES_CONNECTION_STRING = 'postgres://user:password@localhost:5432/none';
});

afterEach(async () => {
  jest.useRealTimers();
  mockConnect.mockReset();
  await closePool();
});

test('success commits and returns the connection', async () => {
  const client = fakeClient();
  mockConnect.mockResolvedValue(client);

  await expect(withDeadlineTransaction(1000, async () => 'done')).resolves.toBe('done');
  expect(said(client)).toEqual([...OPENING, 'COMMIT']);
  expect(client.release.mock.calls).toEqual([[false]]);
});

test('an ordinary failure rolls back and returns the connection', async () => {
  const client = fakeClient(['select slow']);
  mockConnect.mockResolvedValue(client);

  await expect(withDeadlineTransaction(1000, (held) => held.query('select slow'))).rejects.toThrow('failed: select slow');
  expect(said(client)).toEqual([...OPENING, 'select slow', 'ROLLBACK']);
  expect(client.release.mock.calls).toEqual([[false]]);
});

test('a failed rollback discards the connection', async () => {
  const client = fakeClient(['select slow', 'ROLLBACK']);
  mockConnect.mockResolvedValue(client);

  await expect(withDeadlineTransaction(1000, (held) => held.query('select slow'))).rejects.toThrow('failed: select slow');
  expect(client.release.mock.calls).toEqual([[true]]);
});

test('a connection that arrives after the deadline is put back with no BEGIN and no work', async () => {
  jest.useFakeTimers();
  const client = fakeClient();
  let arrive!: (value: unknown) => void;
  mockConnect.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
  const work = jest.fn();

  const refused = expect(withDeadlineTransaction(1000, work)).rejects.toThrow('DATABASE_DEADLINE');
  await jest.advanceTimersByTimeAsync(1000);
  await refused;
  arrive(client);
  await jest.advanceTimersByTimeAsync(0);

  expect(work).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
  expect(client.release.mock.calls).toEqual([[]]);
});

test('a connection held at the deadline is discarded, once, and nothing more is asked of it', async () => {
  jest.useFakeTimers();
  const client = fakeClient();
  mockConnect.mockResolvedValue(client);
  let fail!: (error: Error) => void;

  const refused = expect(withDeadlineTransaction(1000, () => new Promise((_, reject) => { fail = reject; })))
    .rejects.toThrow('DATABASE_DEADLINE');
  await jest.advanceTimersByTimeAsync(1000);
  await refused;
  // Discarded at the deadline, not when the abandoned work gets round to ending.
  expect(client.release.mock.calls).toEqual([[true]]);
  fail(new Error('Connection terminated'));
  await jest.advanceTimersByTimeAsync(0);

  expect(client.release.mock.calls).toEqual([[true]]);
  expect(said(client)).toEqual(OPENING);
});

test('a caller may ask for shorter limits than its deadline, never longer ones', async () => {
  const client = fakeClient();
  mockConnect.mockResolvedValue(client);

  await withDeadlineTransaction(1000, async () => null, { statementTimeoutMs: 60_000, lockTimeoutMs: 500 });

  expect(said(client).slice(1, 3)).toEqual(["set local statement_timeout = '1000ms'", "set local lock_timeout = '500ms'"]);
});

test('its connections come from a small pool whose requests expire; no other caller\'s pool is changed', async () => {
  const made = jest.mocked(Pool);
  made.mockClear();
  mockConnect.mockResolvedValue(fakeClient());

  await withDeadlineTransaction(1000, async () => null);
  await withPoolClient(async () => null);

  expect(made.mock.calls.map((call) => [call[0]?.max, call[0]?.connectionTimeoutMillis])).toEqual([
    [DEADLINE_POOL_MAX, DEADLINE_POOL_CONNECT_TIMEOUT_MS],
    [10, undefined],
  ]);
});

test('closePool closes the name-read pool too', async () => {
  mockConnect.mockResolvedValue(fakeClient());
  const made = jest.mocked(Pool);
  made.mockClear();
  await withDeadlineTransaction(1000, async () => null);
  await withPoolClient(async () => null);
  const ends = made.mock.results.map((result) => (result.value as { end: jest.Mock }).end);

  await closePool();

  expect(ends).toHaveLength(2);
  for (const end of ends) expect(end).toHaveBeenCalledTimes(1);
});
