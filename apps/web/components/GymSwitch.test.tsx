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

describe('a gym that has asked them to join', () => {
  const ASKED = { organization_id: 'gym-2', name: 'Gym Two', role: 'coach' };

  /** The lists change once an answer is taken, as the server's would. */
  function serve(before: unknown, after: unknown, answer: () => Promise<Response> = async () => reply(200, { ok: true })) {
    let answered = false;
    posted = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply(200, answered ? after : before);
      expect(url).toMatch(/\/api\/pilot\/auth\/gyms\/invitations$/);
      posted.push(JSON.parse(String(init.body)));
      const response = await answer();
      answered = true;
      return response;
    }) as unknown as typeof fetch;
    return render(<GymSwitch goTo={jest.fn()} />);
  }
  const openIt = async () => fireEvent.click(await screen.findByRole('button', { name: /^Gym: Gym One/ }));

  test('someone with one gym now has the button, and it says so in words', async () => {
    serve({ gyms: [HERE], invitations: [ASKED] }, {});
    expect(await screen.findByRole('button', { name: /Gym One.*Asked to join/ })).toBeInTheDocument();
    await openIt();
    expect(screen.getByText(/Gym Two has asked you to join as: Coach\. You are not in that gym unless you join/)).toBeInTheDocument();
    expect(posted).toEqual([]);
  });

  test('Join sends the gym and the role they were shown, says they are in, and offers the switch', async () => {
    serve({ gyms: [HERE], invitations: [ASKED] }, { gyms: [HERE, { ...THERE, role: 'coach' }], invitations: [] });
    await openIt();
    const join = screen.getByRole('button', { name: 'Join Gym Two (Coach)' });
    fireEvent.click(join);
    fireEvent.click(join);
    expect(await screen.findByRole('status')).toHaveTextContent('You are now in Gym Two as well.');
    expect(screen.getByRole('button', { name: 'Switch to Gym Two (Coach)' })).toBeEnabled();
    expect(posted).toEqual([{ organization_id: 'gym-2', role: 'coach', accept: true }]);
  });

  test('after an answer the keyboard is on the gym button, and Escape still shuts the list', async () => {
    serve({ gyms: [HERE], invitations: [ASKED] }, { gyms: [HERE, { ...THERE, role: 'coach' }], invitations: [] });
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Join Gym Two (Coach)' }));
    await screen.findByRole('status');
    const gym = screen.getByRole('button', { name: /^Gym: Gym One/ });
    await waitFor(() => expect(gym).toHaveFocus());
    fireEvent.keyDown(gym, { key: 'Escape' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  test.each([
    ['Join', 'Join Gym Two (Coach)'], ['No thanks', 'No thanks to Gym Two'],
  ])('%s: a list that cannot be read again leaves no answered question on the screen', async (choice, name) => {
    let reads = 0;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return reply(200, { ok: true });
      reads += 1;
      return reads === 1 ? reply(200, { gyms: [HERE], invitations: [ASKED] }) : reply(500, {});
    }) as unknown as typeof fetch;
    const { container } = render(<GymSwitch goTo={jest.fn()} />);
    await openIt();
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.queryByText(/has asked you to join/)).toBeNull();
    if (choice === 'Join') expect(await screen.findByRole('button', { name: 'Switch to Gym Two (Coach)' })).toBeInTheDocument();
    else await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  test('No thanks sends no, and the bar is as it was', async () => {
    const { container } = serve({ gyms: [HERE], invitations: [ASKED] }, { gyms: [HERE], invitations: [] });
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'No thanks to Gym Two' }));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(posted).toEqual([{ organization_id: 'gym-2', role: 'coach', accept: false }]);
  });

  test.each([
    ['the server\'s reason', async () => reply(403, { error: 'Sign in again with it, then accept.' }), 'Sign in again with it, then accept.'],
    ['taken back meanwhile', async () => reply(404, { error: 'That invitation is no longer open.' }), 'no longer open'],
    ['a fault', async () => reply(500, { error: 'secret' }), 'Could not save your answer. Try again.'],
    ['no answer', async () => { throw new Error('offline'); }, 'Could not confirm your answer.'],
  ])('an answer that was not taken is said, and nobody is told they joined: %s', async (_, answer, words) => {
    // The question itself may be gone by then; the reason must still be readable.
    serve({ gyms: [HERE], invitations: [ASKED] }, { gyms: [HERE], invitations: [] }, answer);
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Join Gym Two (Coach)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
