/**
 * @jest-environment jsdom
 */

// Lane HOME-1b (CAP-L-014): the Parent Hub's "Exercises to do at home". It
// reads the drill library's home list (home_safe=1) and nothing else, writes
// nothing, draws each drill's name, purpose, setup, how to do it and cues,
// says when none are marked, and says a failed read failed.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import ParentHomeExercises from './ParentHomeExercises';
import ParentHub from './ParentHub';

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

jest.setTimeout(20000);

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
  const section = screen.getByRole('region', { name: 'Exercises to do at home' });
  const [jab, shadow] = Array.from(within(section).getAllByRole('list')[0]!.children) as HTMLElement[];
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
  ['a cue that is not text', jsonResponse({ drills: [{ ...JAB, cues: [{ text: 'Hand home first' }] }] })],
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

test("is on the Parent Hub's Resources tab, and reads the home list only once it is open", async () => {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/pilot/drill-library')) return jsonResponse({ drills: [JAB] });
    if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [] });
    return jsonResponse({ ok: true, items: [], announcements: [], classes: [], registrations: [], attendance: [], card: null });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const homeReads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/drill-library')).map(([url]) => String(url));

  await act(async () => {
    render(<ParentHub />);
  });
  expect(screen.queryByRole('heading', { name: 'Exercises to do at home' })).not.toBeInTheDocument();
  expect(homeReads()).toEqual([]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resources' }));
  });

  expect(await screen.findByRole('heading', { name: 'Jab return' })).toBeInTheDocument();
  expect(homeReads()).toEqual(['/api/pilot/drill-library?home_safe=1']);
});
