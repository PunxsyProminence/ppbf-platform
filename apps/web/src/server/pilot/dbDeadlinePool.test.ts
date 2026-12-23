/**
 * @jest-environment node
 */

// The real pg pool against a server that accepts and then says nothing: a
// connect that stalls must be abandoned, not hold a place in the pool. No
// database is needed. The queued-request half is in
// sessionDisplayName.pg.test.ts.

import net from 'node:net';

import { closePool, getDeadlinePool, withDeadlineTransaction } from './db';

const sockets = new Set<net.Socket>();
const silent = net.createServer((socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => {});
});

beforeAll(async () => {
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const { port } = silent.address() as net.AddressInfo;
  process.env.AZURE_POSTGRES_CONNECTION_STRING = `postgres://user:password@127.0.0.1:${port}/none`;
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
});

afterAll(async () => {
  // Sockets first: a pool still opening a connection would never finish ending.
  for (const socket of sockets) socket.destroy();
  await closePool();
  await new Promise((resolve) => silent.close(resolve));
});

test('a connect that stalls is abandoned and gives its place back', async () => {
  const started = Date.now();
  await expect(withDeadlineTransaction(5000, async () => null)).rejects.toThrow(/timeout/i);

  // The pool's own bound, well inside the caller's deadline.
  expect(Date.now() - started).toBeLessThan(3000);
  expect(getDeadlinePool().totalCount).toBe(0);
}, 20_000);
