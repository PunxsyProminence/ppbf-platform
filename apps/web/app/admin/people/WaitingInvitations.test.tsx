/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import WaitingInvitations from './WaitingInvitations';

const ASKED = { login_email: 'visitor@example.com', role: 'coach', invited_at: '2026-12-31T00:00:00.000Z' };
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

const realFetch = global.fetch;
const onTooLate = jest.fn();
afterEach(() => { global.fetch = realFetch; onTooLate.mockClear(); });

/** Each read takes the next list; the last one stays. */
function serve(lists: unknown[], taken: () => Promise<Response> = async () => reply(200, { ok: true })) {
  const calls: Array<{ method: string; body?: unknown }> = [];
  let reads = 0;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    expect(String(url)).toMatch(/\/api\/pilot\/admin\/staff\/invitations$/);
    calls.push({ method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (init?.method === 'DELETE') return taken();
    const list = lists[Math.min(reads, lists.length - 1)];
    reads += 1;
    return Array.isArray(list) ? reply(200, { invitations: list }) : (list as Response);
  }) as unknown as typeof fetch;
  return calls;
}

test('names who has not answered, in what role, and that they are not in the gym', async () => {
  serve([[ASKED]]);
  render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  expect(await screen.findByText('visitor@example.com (Coach)')).toBeInTheDocument();
  expect(screen.getByText(/They are not in your gym until they accept/)).toBeInTheDocument();
});

test('nobody waiting: nothing drawn', async () => {
  const calls = serve([[]]);
  const { container } = render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  await waitFor(() => expect(calls).toHaveLength(1));
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(container).toBeEmptyDOMElement();
});

test.each([['refused', reply(403, { error: 'x' })], ['a body that is no list', reply(200, {})]])('a list that could not be read is said, not shown as empty: %s', async (_, answer) => {
  serve([answer]);
  render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/Could not read who is still waiting/);
});

test('someone just asked is read in', async () => {
  serve([[], [ASKED]]);
  const { rerender } = render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  rerender(<WaitingInvitations asked={1} onTooLate={onTooLate} />);
  expect(await screen.findByText('visitor@example.com (Coach)')).toBeInTheDocument();
});

test('taking one back sends that address and reads the list again', async () => {
  const calls = serve([[ASKED], []]);
  render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Take back the question to visitor@example.com' }));
  await waitFor(() => expect(screen.queryByText(/visitor@example.com/)).toBeNull());
  expect(onTooLate).not.toHaveBeenCalled();
  expect(calls).toEqual([{ method: 'GET' }, { method: 'DELETE', body: { login_email: 'visitor@example.com' } }, { method: 'GET' }]);
});

test('one that was gone before it could be taken back is said, not shown as taken back', async () => {
  serve([[ASKED], []], async () => reply(404, { error: 'gone' }));
  render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  fireEvent.click(await screen.findByRole('button', { name: /Take back/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Too late to take back the question to visitor@example.com: they have answered, or someone else took it back/);
  expect(await screen.findByText('Nobody is waiting to answer.')).toBeInTheDocument();
  expect(onTooLate).toHaveBeenCalledTimes(1);
});

test('one that failed is said', async () => {
  serve([[ASKED]], async () => reply(500, { error: 'secret' }));
  const failed = render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  fireEvent.click(await screen.findByRole('button', { name: /Take back/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not take back the question to visitor@example.com. Try again.');
  failed.unmount();

  serve([[ASKED]], async () => { throw new Error('offline'); });
  render(<WaitingInvitations asked={0} onTooLate={onTooLate} />);
  fireEvent.click(await screen.findByRole('button', { name: /Take back/ }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/Could not confirm/);
});
