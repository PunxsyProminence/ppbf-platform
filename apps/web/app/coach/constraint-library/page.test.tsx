/**
 * @jest-environment jsdom
 */

// The Constraint Library page (CAP-F-007, lane CONSTR-1). What these pin: each
// constraint with every drill level that uses it, linked to its drill; the drill
// page's own words for adoption and draft state; search over constraint text and
// drill names; no authoring control; an empty library and a failed read each
// say what they mean; the count of levels with no constraint written.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import ConstraintLibraryPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const USE = {
  drill_id: 'drl 1',
  drill_name: 'Slip line',
  discipline: 'boxing',
  category: 'defense',
  scale_level: 'A',
  authoring_state: 'authored',
  lifecycle: 'operational',
  draft: false,
  labelled: true,
};

const LIBRARY = {
  entries: [
    { text: 'Hands high', also_written: [], uses: [{ ...USE, drill_id: 'd3', drill_name: 'Parry ladder', scale_level: 'B', lifecycle: 'available', draft: true }] },
    {
      text: 'Hands up',
      also_written: ['hands up'],
      uses: [
        USE,
        { ...USE, drill_id: 'd2', drill_name: 'Catch and pass', scale_level: 'C', authoring_state: 'scaffold_needs_coach_review', labelled: false, draft: null },
      ],
    },
  ],
  levels_without_constraint: 4,
};

function mockFetch(options: { body?: unknown; ok?: boolean; seenUrls?: string[] }) {
  return jest.fn(async (input: RequestInfo | URL) => {
    options.seenUrls?.push(String(input));
    return { ok: options.ok ?? true, status: options.ok === false ? 500 : 200, json: async () => options.body ?? {} } as Response;
  }) as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<ConstraintLibraryPage />);
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('each constraint lists its drill levels, linked to the drill, in the drill page words', async () => {
  const seenUrls: string[] = [];
  global.fetch = mockFetch({ body: LIBRARY, seenUrls });
  await renderPage();

  expect(seenUrls).toEqual([expect.stringMatching(/\/api\/pilot\/coach\/constraint-library$/)]);
  const handsUp = screen.getByRole('heading', { name: /Hands up/ }).closest('li') as HTMLElement;
  expect(within(handsUp).getByText(/Also written as: “hands up”/)).toBeTruthy();

  const link = within(handsUp).getByRole('link', { name: 'Slip line' });
  expect(link.getAttribute('href')).toBe('/coach/drills?drill_id=drl%201');
  expect(link.closest('li')?.textContent).toBe('Slip line · Easier (A) · boxing / defense · Operational in this gym');

  const draftLine = within(handsUp).getByRole('link', { name: 'Catch and pass' }).closest('li') as HTMLElement;
  expect(draftLine.textContent).toContain('Harder (C)');
  expect(draftLine.textContent).toContain('· draft, not floor-validated');
  // No label row: nothing records the AI-draft state, so it says so rather than looking done.
  expect(draftLine.textContent).toContain('(draft status not checked)');

  const highLine = screen.getByRole('link', { name: 'Parry ladder' }).closest('li') as HTMLElement;
  expect(highLine.textContent).toContain('Standard (B)');
  expect(highLine.textContent).toContain('Not adopted');
  expect(highLine.textContent).toContain('DRAFT, FOR COACH REVIEW');

  expect(screen.getByText('4 drill levels have no constraint written.')).toBeTruthy();
  // Read-only: no add, edit, delete or save control anywhere on the page.
  expect(screen.queryByRole('button', { name: /add|edit|delete|save/i })).toBeNull();
});

test('search narrows by constraint text or drill name, and says when nothing matches', async () => {
  global.fetch = mockFetch({ body: LIBRARY });
  await renderPage();

  fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'parry' } });
  expect(screen.getByRole('heading', { name: /Hands high/ })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /Hands up/ })).toBeNull();

  fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'HANDS UP' } });
  expect(screen.getByRole('heading', { name: /Hands up/ })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /Hands high/ })).toBeNull();

  fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'footwork' } });
  expect(screen.getByText('Nothing matches this search.')).toBeTruthy();
});

test('an empty library says none is written yet', async () => {
  global.fetch = mockFetch({ body: { entries: [], levels_without_constraint: 0 } });
  await renderPage();

  expect(screen.getByText(/none is written yet/)).toBeTruthy();
  expect(screen.queryByText(/no constraint written/)).toBeNull();
});

test('a failed read says constraints may exist that are not shown', async () => {
  global.fetch = mockFetch({ ok: false });
  await renderPage();

  expect(screen.getByRole('alert').textContent).toContain('Constraints may exist that are not shown here.');
  expect(screen.queryByText(/none is written yet/)).toBeNull();
});
