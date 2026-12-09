/**
 * @jest-environment jsdom
 */

// The Regression Library page (CAP-D-011, lane REGLAD-1). What these pin: a
// drill is found by name from the drill page's own list and opened; its
// Standard and Easier levels show in the drill page's words; the line that no
// easier drill is recorded is always there; same-skill drills are named as an
// earlier band, never as easier versions, with the band's AI-draft mark; the
// family line is the registry's; a failed read says so. EASYLINK-1: the links
// coaches recorded show where the nothing-below line is, which stays when there
// are none; each opens its own entry; the one write is add or remove a link,
// and a refusal is said in plain words.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import RegressionLibraryPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const LIST = { drills: [{ drill_id: 'hook 1', name: 'Lead hook on pads', difficulty: 'intermediate' }, { drill_id: 'jab', name: 'Jab line', difficulty: 'beginner' }] };

const level = (scale_level: string, demand: string, extra: Record<string, unknown> = {}) => ({
  scale_level, demand_description: demand, constraint_applied: '', contact_level: 'none', coach_watch_point: '',
  authoring_state: 'authored', draft: false, ...extra,
});

const OPTIONS = {
  drill: {
    drill_id: 'hook 1', name: 'Lead hook on pads', discipline: 'boxing', category: 'offense', difficulty: 'intermediate',
    difficulty_draft: true, labelled: true, skill_id: 'SK-HOOK-01', lifecycle: 'operational', current_version: true,
  },
  as_designed: level('B', 'Hook at pace'),
  easier: level('A', 'Slow hook, hold the finish', { constraint_applied: 'Pads held still', authoring_state: 'scaffold_needs_coach_review' }),
  earlier_bands: {
    status: 'listed',
    bands: [{ band: 'beginner', drills: [{ drill_id: 'wall', name: 'Hook against the wall', discipline: 'boxing', category: 'offense', difficulty: 'beginner', lifecycle: 'available', difficulty_draft: null, labelled: false }] }],
  },
  family: { status: 'families', family_id: 'SKILL-04', family_name: 'Hooks', prerequisites: [{ family_id: 'SKILL-01', name: 'Stance / Guard / Reset' }] },
  easier_links: [],
};

function mockFetch(options: { detail?: unknown; detailOk?: boolean; seenUrls?: string[] }) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    options.seenUrls?.push(url);
    const detail = url.includes('/coach/regression-library');
    const ok = detail ? options.detailOk ?? true : true;
    return { ok, status: ok ? 200 : 404, json: async () => (detail ? options.detail ?? OPTIONS : LIST) } as Response;
  }) as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<RegressionLibraryPage />);
  });
}

async function openHook() {
  fireEvent.change(screen.getByLabelText('Find a drill'), { target: { value: 'hook' } });
  expect(screen.queryByRole('button', { name: /Jab line/ })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Lead hook on pads · intermediate' }));
  });
}

afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

test('a found drill opens with its own levels, the nothing-below line, the earlier band and the registry family', async () => {
  const seenUrls: string[] = [];
  global.fetch = mockFetch({ seenUrls });
  await renderPage();
  await openHook();

  expect(seenUrls).toEqual([
    expect.stringMatching(/\/api\/pilot\/drill-library$/),
    expect.stringMatching(/\/api\/pilot\/coach\/regression-library\?drill_id=hook%201$/),
  ]);
  expect(screen.getByRole('link', { name: 'Lead hook on pads' }).getAttribute('href')).toBe('/coach/drills?drill_id=hook%201');

  const designed = screen.getByRole('heading', { name: 'As designed: Standard (B)' }).closest('section') as HTMLElement;
  expect(designed.textContent).toContain('Hook at pace');
  const easier = screen.getByRole('heading', { name: 'One step easier, inside this drill: Easier (A)' }).closest('section') as HTMLElement;
  expect(easier.textContent).toContain('Slow hook, hold the finish');
  expect(easier.textContent).toContain('Constraint: Pads held still');
  expect(easier.textContent).toContain('· draft, not floor-validated');
  expect(screen.getByText(/No drill in this library is recorded as an easier version of this one\./)).toBeTruthy();

  const band = screen.getByRole('heading', { name: 'Same skill, earlier difficulty band' }).closest('section') as HTMLElement;
  expect(band.textContent).toContain('being listed here does not record one as an easier version of it');
  const wall = within(band).getByRole('link', { name: 'Hook against the wall' }).closest('li') as HTMLElement;
  // No label row for that version: its band says draft status is not checked, never looks done.
  expect(wall.textContent).toBe('Hook against the wall · beginner(draft status not checked) · boxing / offense · Not adopted');
  // The drill's own band carries the AI-draft mark its label records.
  expect(screen.getByText(/boxing \/ offense · intermediate/).textContent).toContain('DRAFT, FOR COACH REVIEW');

  expect(screen.getByText('Hooks needs: Stance / Guard / Reset.')).toBeTruthy();
  // Nothing frames the related records as a ladder of easier steps (review finding, lane REGLAD-1).
  expect(document.body.textContent).not.toMatch(/step by step|next step down|easier drills?:/i);
  // The one write is the links section's: no edit, delete or save control, and no remove with no link.
  expect(screen.queryByRole('button', { name: /edit|delete|save|remove/i })).toBeNull();
  expect(screen.getByRole('button', { name: 'Record as an easier option' })).toBeTruthy();
});

test('a drill named in ?drill_id= opens; no same-skill drill and an across-all family each say what they mean', async () => {
  window.history.replaceState(null, '', '/coach/regression-library?drill_id=hook%201');
  global.fetch = mockFetch({
    detail: {
      ...OPTIONS,
      easier: null,
      earlier_bands: { status: 'listed', bands: [] },
      family: { status: 'across_all', family_id: 'SKILL-12', family_name: 'Film-to-Drill Transfer', registry_text: 'registry + film inputs' },
    },
  });
  await renderPage();

  expect(screen.getByText('No easier level is recorded for this drill.')).toBeTruthy();
  expect(screen.getByText('No drill of this skill is recorded at an earlier band.')).toBeTruthy();
  expect(screen.getByText('Film-to-Drill Transfer runs across all families; the registry says: “registry + film inputs”.')).toBeTruthy();
});

test('a failed read says so', async () => {
  global.fetch = mockFetch({ detailOk: false });
  await renderPage();
  await openHook();

  expect(screen.getByRole('alert').textContent).toContain('Unable to load what the library records for this drill.');
  expect(screen.queryByRole('heading', { name: /As designed/ })).toBeNull();
});

const LINKED = {
  ...OPTIONS,
  easier_links: [{
    link_id: '6f1c2a54-1d0e-4a8b-9a51-0c3a1f8f6b10', drill_id: 'jab', name: 'Jab line', difficulty: 'beginner', version: 2,
    recorded_version: 1, note: 'Before the hook', recorded_by_role: 'organization_admin', recorded_at: '2026-12-01T17:00:00.000Z',
    lifecycle: 'retired',
  }],
};

type Call = { url: string; method: string; body?: unknown };

/** Reads answer from the queue of entries; writes answer as given. */
function writeFetch(calls: Call[], entries: unknown[], write: { ok: boolean; status: number; body: unknown } = { ok: true, status: 201, body: {} }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (method !== 'GET') return { ok: write.ok, status: write.status, json: async () => write.body } as Response;
    const detail = url.includes('/coach/regression-library');
    const body = detail ? (entries.length > 1 ? entries.shift() : entries[0]) : LIST;
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as unknown as typeof fetch;
}

test('a recorded link shows where the nothing-below line was, opens its own entry, and can be removed', async () => {
  const calls: Call[] = [];
  global.fetch = writeFetch(calls, [LINKED, OPTIONS], { ok: true, status: 200, body: {} });
  await renderPage();
  await openHook();

  const section = screen.getByRole('heading', { name: 'Easier options coaches recorded' }).closest('section') as HTMLElement;
  expect(section.textContent).not.toContain('No drill in this library is recorded as an easier version');
  const item = within(section).getByRole('button', { name: 'Jab line' }).closest('li') as HTMLElement;
  expect(item.textContent).toContain('Jab line · beginner · Retired in this gym · Recorded on version 1.');
  expect(item.textContent).toContain('An easier option, recorded by an organization admin on December 1, 2026.');
  expect(item.textContent).toContain('“Before the hook”');
  // Nothing ranks or counts the links.
  expect(section.textContent).not.toMatch(/\b(best|rank|score)\b|1 of|#1/i);
  // The drill already linked is not offered again.
  expect(within(section).queryByRole('option', { name: /Jab line/ })).toBeNull();

  await act(async () => {
    fireEvent.click(within(item).getByRole('button', { name: 'Remove this link' }));
  });
  expect(calls.find((call) => call.method === 'DELETE')?.url)
    .toMatch(/\/api\/pilot\/coach\/regression-library\/easier-links\?link_id=6f1c2a54-1d0e-4a8b-9a51-0c3a1f8f6b10$/);
  // Reloaded after the write: none left, so the line is back.
  expect(screen.getByText(/No drill in this library is recorded as an easier version of this one\./)).toBeTruthy();
});

test('a linked drill opens its own entry, which shows only its own links', async () => {
  const calls: Call[] = [];
  global.fetch = writeFetch(calls, [LINKED, { ...OPTIONS, drill: { ...OPTIONS.drill, drill_id: 'jab', name: 'Jab line' } }]);
  await renderPage();
  await openHook();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Jab line' }));
  });
  expect(calls.filter((call) => call.method === 'GET').map((call) => call.url).at(-1))
    .toMatch(/\/api\/pilot\/coach\/regression-library\?drill_id=jab$/);
  expect(screen.getByRole('link', { name: 'Jab line' })).toBeTruthy();
  expect(screen.getByText(/No drill in this library is recorded as an easier version of this one\./)).toBeTruthy();
});

test('adding a link sends the two drills and the note; a refusal is said in plain words', async () => {
  const calls: Call[] = [];
  global.fetch = writeFetch(calls, [OPTIONS], { ok: false, status: 409, body: { error: 'conflict', code: 'LINK_EXISTS' } });
  await renderPage();
  await openHook();

  const chooser = screen.getByLabelText('Drill') as HTMLSelectElement;
  // This drill itself is not offered.
  expect([...chooser.options].map((option) => option.value)).toEqual(['', 'jab']);
  fireEvent.change(chooser, { target: { value: 'jab' } });
  fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Before the hook' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record as an easier option' }));
  });

  expect(calls.find((call) => call.method === 'POST')).toEqual({
    url: expect.stringMatching(/\/api\/pilot\/coach\/regression-library\/easier-links$/),
    method: 'POST',
    body: { drill_id: 'hook 1', easier_drill_id: 'jab', note: 'Before the hook' },
  });
  expect(screen.getByRole('alert').textContent).toBe('That drill is already recorded as an easier option for this one.');
});

test('a version that is not current offers no form; a links read that failed says so', async () => {
  global.fetch = writeFetch([], [{ ...OPTIONS, drill: { ...OPTIONS.drill, current_version: false }, easier_links: null }]);
  await renderPage();
  await openHook();

  expect(screen.getByText('Open the current version of this drill to add an easier option.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Record as an easier option' })).toBeNull();
  expect(screen.getByText('The easier options coaches recorded could not be read.')).toBeTruthy();
  expect(screen.queryByText(/No drill in this library is recorded as an easier version/)).toBeNull();
});

test('a failed reload after a write drops the entry, never leaves the removed link on screen', async () => {
  const calls: Call[] = [];
  let reads = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (method !== 'GET') return { ok: true, status: 200, json: async () => ({}) } as Response;
    if (!url.includes('/coach/regression-library')) return { ok: true, status: 200, json: async () => LIST } as Response;
    reads += 1;
    return (reads === 1 ? { ok: true, status: 200, json: async () => LINKED } : { ok: false, status: 500, json: async () => ({}) }) as Response;
  }) as unknown as typeof fetch;
  await renderPage();
  await openHook();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove this link' }));
  });
  expect(screen.getByRole('alert').textContent).toContain('Unable to load what the library records for this drill.');
  expect(screen.queryByRole('button', { name: 'Remove this link' })).toBeNull();
});

test('a write that returns after the coach opened another drill does not take them back', async () => {
  const calls: Call[] = [];
  let finishRemove: (() => void) | undefined;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (method === 'DELETE') {
      await new Promise<void>((resolve) => { finishRemove = resolve; });
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }
    if (!url.includes('/coach/regression-library')) return { ok: true, status: 200, json: async () => LIST } as Response;
    const jab = url.endsWith('drill_id=jab');
    return { ok: true, status: 200, json: async () => (jab ? { ...OPTIONS, drill: { ...OPTIONS.drill, drill_id: 'jab', name: 'Jab line' } } : LINKED) } as Response;
  }) as unknown as typeof fetch;
  await renderPage();
  await openHook();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove this link' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Jab line' }));
  });
  expect(screen.getByRole('link', { name: 'Jab line' })).toBeTruthy();
  await act(async () => {
    finishRemove?.();
  });

  expect(screen.getByRole('link', { name: 'Jab line' })).toBeTruthy();
  expect(calls.filter((call) => call.method === 'GET' && call.url.includes('drill_id=hook')).length).toBe(1);
});
