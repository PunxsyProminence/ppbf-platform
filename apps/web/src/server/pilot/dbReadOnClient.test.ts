/**
 * readOnClient: the re-read inside a transaction stays on its one connection,
 * one query at a time, and leaves nothing running when it returns.
 */
import { query, queryOne, readOnClient, withPoolClient, withTransaction } from './db';

function fakeClient() {
  const log: string[] = [];
  return {
    log,
    query: jest.fn(async (text: string) => {
      log.push(`start ${text}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push(`end ${text}`);
      if (text === 'bad') throw new Error('bad query');
      return { rows: [{ text }] };
    }),
  };
}

it('sends query and queryOne to the client, one at a time', async () => {
  const client = fakeClient();
  const result = await readOnClient(client as never, () => Promise.all([query('a'), queryOne('b')]));
  expect(result).toEqual([[{ text: 'a' }], { text: 'b' }]);
  expect(client.log).toEqual(['start a', 'end a', 'start b', 'end b']);
});

it('waits for what was already asked, and refuses anything asked after it has failed', async () => {
  const client = fakeClient();
  let late: Promise<unknown> | undefined;
  const run = readOnClient(client as never, () => Promise.all([
    query('bad'),
    query('b'),
    new Promise((resolve) => setTimeout(resolve, 40)).then(() => {
      late = query('c').catch((error: Error) => error.message);
    }),
  ]));
  await expect(run).rejects.toThrow('bad query');
  expect(client.log).toEqual(['start bad', 'end bad', 'start b', 'end b']);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await expect(late).resolves.toBe('READ_ON_CLIENT_CLOSED');
  expect(client.query).toHaveBeenCalledTimes(2);
});

it.each([
  ['withTransaction', withTransaction],
  ['withPoolClient', withPoolClient],
])('refuses %s inside the scope, before taking a connection', async (_name, take) => {
  const client = fakeClient();
  const inside = jest.fn(async () => undefined);
  await expect(readOnClient(client as never, () => take(inside))).rejects.toThrow('CONNECTION_INSIDE_READ_ON_CLIENT');
  expect(inside).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});
