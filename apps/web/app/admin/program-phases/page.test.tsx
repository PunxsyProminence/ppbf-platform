/**
 * @jest-environment jsdom
 */

// Program phases page. What these pin: the current phase and closed
// history render distinctly (past phases keep their dates rather than
// disappearing), starting a phase posts the declared facts, and an
// incomplete declaration never leaves the page.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import ProgramPhasesPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const PHASES = [
  {
    phase_id: 'ph-2', program_name: 'Youth Boxing', phase_name: 'Competition prep',
    focus: 'live rounds', started_on: '2026-03-01', ended_on: null, notes: '', state: 'current',
  },
  {
    phase_id: 'ph-1', program_name: 'Youth Boxing', phase_name: 'Foundation',
    focus: '', started_on: '2026-01-01', ended_on: '2026-02-28', notes: '', state: 'closed',
  },
];

const PROGRAMS = [
  { program_id: 'p1', program_name: 'Youth Boxing', status: 'active' },
  { program_id: 'p2', program_name: 'Fight Camp', status: 'active' },
];

function mockFetch(capture: { posts: unknown[] }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      capture.posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (String(input).includes('/admin/programs')) {
      return { ok: true, json: async () => ({ items: PROGRAMS }) } as Response;
    }
    return { ok: true, json: async () => ({ items: PHASES }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the current phase and closed history both render, history keeping its dates', async () => {
  global.fetch = mockFetch({ posts: [] });

  await act(async () => {
    render(<ProgramPhasesPage />);
  });

  expect(await screen.findByText('current')).toBeTruthy();
  expect(screen.getByText('closed')).toBeTruthy();
  expect(screen.getByText(/Youth Boxing — Competition prep/)).toBeTruthy();
  expect(screen.getByText(/Jan 1, 2026 → Feb 28, 2026/)).toBeTruthy();
  expect(screen.getByText(/Mar 1, 2026 → open/)).toBeTruthy();
});

test('starting a phase posts the declared facts; an incomplete declaration never leaves the page', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<ProgramPhasesPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start phase' }));
  });
  expect(capture.posts).toHaveLength(0);
  expect(screen.getByText(/needs a program, a name, and a start date/)).toBeTruthy();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Program'), { target: { value: 'Youth Boxing' } });
    fireEvent.change(screen.getByLabelText('Phase name'), { target: { value: 'Off season' } });
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-06-01' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start phase' }));
  });

  expect(capture.posts).toHaveLength(1);
  expect(capture.posts[0]).toMatchObject({
    program_name: 'Youth Boxing', phase_name: 'Off season', started_on: '2026-06-01',
  });
});

test('the program is picked from the gym list, never typed', async () => {
  global.fetch = mockFetch({ posts: [] });

  await act(async () => {
    render(<ProgramPhasesPage />);
  });

  const field = screen.getByLabelText('Program') as HTMLSelectElement;
  expect(field.tagName).toBe('SELECT');
  expect(Array.from(field.options).map((o) => o.value)).toEqual(['', 'Youth Boxing', 'Fight Camp']);
});

test('an unreadable program list says so and does not pass for an empty one', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/admin/programs')) return { ok: false, json: async () => ({}) } as Response;
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ProgramPhasesPage />);
  });

  expect(screen.getByText(/program list could not be read/)).toBeTruthy();
  expect(screen.queryByText(/No programs yet/)).toBeNull();
});

// The server decides the state from the gym day; a missing end date is not "current" (26D-F11).
test('an upcoming phase is not badged current, and the running one stays current with its last day', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/admin/programs')) return { ok: true, json: async () => ({ items: PROGRAMS }) } as Response;
    return {
      ok: true,
      json: async () => ({
        items: [
          { ...PHASES[0], ended_on: '2099-05-31' },
          { ...PHASES[0], phase_id: 'ph-3', phase_name: 'Off season', started_on: '2099-06-01', state: 'upcoming' },
        ],
      }),
    } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ProgramPhasesPage />);
  });

  const running = screen.getByText(/Youth Boxing — Competition prep/).closest('li') as HTMLElement;
  const next = screen.getByText(/Youth Boxing — Off season/).closest('li') as HTMLElement;
  expect(within(running).getByText('current')).toBeTruthy();
  expect(within(next).getByText('upcoming')).toBeTruthy();
  expect(within(next).queryByText('current')).toBeNull();
  expect(within(running).getByRole('button', { name: 'Change the last day' })).toBeTruthy();
  expect(within(next).getByRole('button', { name: 'Set the last day' })).toBeTruthy();
});

test('only an upcoming phase can be cancelled, and only after a confirm', async () => {
  const capture = { posts: [] as unknown[] };
  const base = mockFetch(capture);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method || String(input).includes('/admin/programs')) return base(input, init);
    return {
      ok: true,
      json: async () => ({
        items: [...PHASES, { ...PHASES[0], phase_id: 'ph-3', phase_name: 'Off season', started_on: '2099-06-01', state: 'upcoming' }],
      }),
    } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ProgramPhasesPage />);
  });

  expect(screen.getAllByRole('button', { name: 'Cancel queued phase' })).toHaveLength(1);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel queued phase' }));
  });
  expect(capture.posts).toHaveLength(0);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove queued phase' }));
  });
  expect(capture.posts).toEqual([{ phase_id: 'ph-3', cancel: true }]);
});
