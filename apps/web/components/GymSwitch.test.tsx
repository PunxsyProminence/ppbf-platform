/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import GymSwitch from './GymSwitch';

const HERE = { organization_id: 'gym-1', name: 'Gym One', role: 'coach', current: true, sign_in_needed: null };
const THERE = { organization_id: 'gym-2', name: 'Gym Two', role: 'parent', current: false, sign_in_needed: null };
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

const realFetch = global.fetch;
let posted: unknown[];
let goTo: jest.Mock;
afterEach(() => { global.fetch = realFetch; });

async function show(gyms: unknown, answer: () => Promise<Response> = async () => reply(200, { ok: true })) {
  posted = [];
  goTo = jest.fn();
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/session')) return reply(200, { authenticated: true, role: 'parent', account_id: 'p', organization_id: 'gym-2', auth_provider: 'microsoft' });
    if (init?.method !== 'POST') return Array.isArray(gyms) ? reply(200, { gyms }) : (gyms as Response);
    posted.push(JSON.parse(String(init.body)));
    return answer();
  }) as unknown as typeof fetch;
  const view = render(<GymSwitch goTo={goTo} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  return view;
}

test.each([['one gym', [HERE]], ['no list', reply(500, {})], ['signed out', reply(401, {})]])('%s: draws nothing', async (_, gyms) => {
  const { container } = await show(gyms);
  expect(container).toBeEmptyDOMElement();
});

test('names the gym you are in, and the other with your role there; pressing it lands where that role signs in to', async () => {
  await show([HERE, THERE]);
  const gym = await screen.findByRole('button', { name: /^Gym: Gym One/ });
  expect(gym).toHaveAttribute('aria-expanded', 'false');
  // The other gym is a press away, not a second control on the bar.
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(gym);
  expect(gym).toHaveAttribute('aria-expanded', 'true');
  const button = screen.getByRole('button', { name: 'Switch to Gym Two (Parent)' });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(goTo).toHaveBeenCalledWith('/parent/dashboard'));
  expect(posted).toEqual([{ organization_id: 'gym-2' }]);
  // Held until the next page loads.
  expect(button).toBeDisabled();
});

test.each([
  ['the server\'s reason', async () => reply(403, { error: 'Sign in again with Microsoft, then switch.' }), /Sign in again with Microsoft/],
  ['an ended session', async () => reply(401, { error: 'Unauthorized' }), /Reload the page/],
  ['a fault', async () => reply(500, { error: 'secret' }), /Could not switch gyms/],
  ['no answer', async () => { throw new Error('offline'); }, /Could not confirm the switch/],
])('a switch that did not happen says so: %s', async (_, answer, words) => {
  await show([HERE, THERE], answer);
  fireEvent.click(await screen.findByRole('button', { name: /^Gym: Gym One/ }));
  const button = screen.getByRole('button', { name: /Switch to Gym Two/ });
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent(words);
  expect(goTo).not.toHaveBeenCalled();
  expect(button).toBeEnabled();
});

test('the list shuts on Escape, back on its button, and on a press elsewhere', async () => {
  await show([HERE, THERE]);
  const gym = await screen.findByRole('button', { name: /^Gym: Gym One/ });
  fireEvent.click(gym);
  fireEvent.keyDown(screen.getByRole('button', { name: /Switch to Gym Two/ }), { key: 'Escape' });
  expect(screen.queryByRole('button', { name: /Switch to Gym Two/ })).toBeNull();
  expect(gym).toHaveFocus();
  fireEvent.click(gym);
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('button', { name: /Switch to Gym Two/ })).toBeNull();
});
