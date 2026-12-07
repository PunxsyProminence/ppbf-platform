/**
 * @jest-environment jsdom
 */

// Lane HOME-1b (CAP-L-014): the Parent Hub's "Exercises to do at home". It
// reads the drill library's home list (home_safe=1) and nothing else, writes
// nothing, draws each drill's name, purpose, setup, how to do it and cues,
// says when none are marked, and says a failed read failed.

import '@testing-library/jest-dom';
import { act, render, screen, within } from '@testing-library/react';

import ParentHomeExercises from './ParentHomeExercises';

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

const JAB = {
  drill_id: 'ref-jab',
  name: 'Jab return',
  purpose: 'Bring the hand home after every jab.',
  setup: 'A clear space and a mirror.',
  execution: 'Stance.\nJab.\nReturn to the chin.',
  contact_level: 'none',
  requires_coach_authorization: false,
  cues: ['Hand home first', 'Chin down'],
};
const SHADOW = {
  drill_id: 'ref-shadow',
  name: 'Shadow footwork',
  purpose: 'Move in and out on balance.',
  setup: '',
  execution: 'Step in, step out.',
  contact_level: 'none',
  requires_coach_authorization: false,
  cues: [],
};

async function renderWith(response: Response | (() => Promise<Response>)) {
  const fetchMock = jest.fn(typeof response === 'function' ? response : async () => response);
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<ParentHomeExercises />);
  });
  return fetchMock;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('reads the home list only, once, and writes nothing', async () => {
  const fetchMock = await renderWith(jsonResponse({ drills: [JAB] }));

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/pilot/drill-library?home_safe=1');
  expect(init.method ?? 'GET').toBe('GET');
  expect(init.credentials).toBe('include');
});

test('draws each marked drill: name, purpose, setup, how to do it and its cues', async () => {
  await renderWith(jsonResponse({ drills: [JAB, SHADOW] }));

  expect(screen.getByRole('heading', { name: 'Exercises to do at home' })).toBeInTheDocument();
  // The drills are the list's own items; each drill's cues are a list inside it.
  const [jab, shadow] = Array.from(screen.getByRole('list', { name: 'Exercises to do at home' }).children) as HTMLElement[];
  expect(within(jab!).getByRole('heading', { name: 'Jab return' })).toBeInTheDocument();
  expect(jab!.textContent).toContain('Bring the hand home after every jab.');
  expect(jab!.textContent).toContain('SetupA clear space and a mirror.');
  expect(jab!.textContent).toContain('How to do it');
  expect(jab!.textContent).toContain('Return to the chin.');
  expect(within(jab!).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Hand home first', 'Chin down']);

  // An empty field is left out, not drawn as an empty heading.
  expect(within(shadow!).getByRole('heading', { name: 'Shadow footwork' })).toBeInTheDocument();
  expect(shadow!.textContent).not.toContain('Setup');
  expect(shadow!.textContent).not.toContain('Coaching cues');
});

test('says when the gym has marked none', async () => {
  await renderWith(jsonResponse({ drills: [] }));

  expect(screen.getByText('The gym has not marked any exercises safe to do at home yet.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([
  ['a refused read', jsonResponse({ error: 'Forbidden' }, false)],
  ['an answer that is not a list', jsonResponse({ drills: 'nope' })],
  ['a row missing its fields', jsonResponse({ drills: [{ drill_id: 'ref-jab' }] })],
])('says %s failed, never "none marked"', async (_label, response) => {
  await renderWith(response);

  expect(screen.getByRole('alert')).toHaveTextContent('The home exercises could not be loaded.');
  expect(screen.queryByText(/has not marked any/)).not.toBeInTheDocument();
});

test('says a dropped connection failed', async () => {
  await renderWith(async () => {
    throw new TypeError('Failed to fetch');
  });

  expect(screen.getByRole('alert')).toHaveTextContent('The home exercises could not be loaded.');
});
