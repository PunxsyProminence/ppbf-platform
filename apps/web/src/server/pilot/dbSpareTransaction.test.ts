/**
 * @jest-environment node
 */

// withSpareTransaction (db.ts): a read nobody waits for. It is skipped when the
// pool is busy, given up when no connection comes in time, and always gives the
// connection back.

const connect = jest.fn();
const pool = { totalCount: 0, idleCount: 0, waitingCount: 0, connect, on: jest.fn(), end: jest.fn() };
jest.mock('pg', () => ({ Pool: jest.fn(() => pool), types: { setTypeParser: jest.fn() } }));
jest.mock('./env', () => ({ getAzurePostgresConnectionString: () => 'postgres://test@localhost/test' }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { withSpareTransaction } = require('./db') as typeof import('./db');

const query = jest.fn<Promise<{ rows: unknown[] }>, [string]>(async () => ({ rows: [] }));
const release = jest.fn();
const connection = { query, release };
const sql = () => query.mock.calls.map((call) => call[0]);

beforeEach(() => {
  Object.assign(pool, { totalCount: 0, idleCount: 0, waitingCount: 0 });
  connect.mockReset().mockResolvedValue(connection);
  query.mockReset().mockResolvedValue({ rows: [] });
  release.mockReset();
});
afterEach(() => jest.useRealTimers());

it.each([
  ['others are already waiting', { waitingCount: 1, idleCount: 3, totalCount: 4 }],
  ['it is full with nothing idle', { waitingCount: 0, idleCount: 0, totalCount: 10 }],
])('takes nothing from the pool when %s', async (_label, counts) => {
  Object.assign(pool, counts);
  const work = jest.fn();

  await expect(withSpareTransaction(500, work)).resolves.toBeNull();
  expect(connect).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();
});

it.each([
  ['an idle connection at full size', { idleCount: 1, totalCount: 10 }],
  ['room to open one', { idleCount: 0, totalCount: 9 }],
])('runs read only with %s, and releases it', async (_label, counts) => {
  Object.assign(pool, counts);

  await expect(withSpareTransaction(500, async () => 'name')).resolves.toBe('name');
  expect(sql()).toEqual(['BEGIN READ ONLY', 'COMMIT']);
  expect(release.mock.calls).toEqual([[false]]);
});

it('gives up after the wait, and hands back the late connection unused', async () => {
  jest.useFakeTimers();
  let arrive!: (value: typeof connection) => void;
  connect.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
  const work = jest.fn();
  let result: unknown = 'still waiting';
  void withSpareTransaction(500, work).then((value) => { result = value; });

  await jest.advanceTimersByTimeAsync(499);
  expect(result).toBe('still waiting');
  await jest.advanceTimersByTimeAsync(1);
  expect(result).toBeNull();

  arrive(connection);
  await jest.advanceTimersByTimeAsync(0);
  expect(release).toHaveBeenCalledTimes(1);
  expect(work).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it('passes on a failed connect and holds nothing', async () => {
  connect.mockRejectedValue(new Error('no server'));

  await expect(withSpareTransaction(500, jest.fn())).rejects.toThrow('no server');
  expect(release).not.toHaveBeenCalled();
});

it('rolls back failed work and releases', async () => {
  await expect(withSpareTransaction(500, async () => { throw new Error('work'); })).rejects.toThrow('work');
  expect(sql()).toEqual(['BEGIN READ ONLY', 'ROLLBACK']);
  expect(release.mock.calls).toEqual([[false]]);
});

it('discards a connection that cannot roll back', async () => {
  query.mockImplementation(async (text: string) => {
    if (text === 'ROLLBACK') throw new Error('gone');
    return { rows: [] };
  });

  await expect(withSpareTransaction(500, async () => { throw new Error('work'); })).rejects.toThrow('work');
  expect(release.mock.calls).toEqual([[true]]);
});
