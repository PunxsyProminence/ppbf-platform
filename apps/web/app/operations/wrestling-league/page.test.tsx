/**
 * @jest-environment jsdom
 */

// The wrestling-league skeleton page (owner decision 2026-08-15: deliberately
// skeletal). What these pin: the page states its own limits instead of
// pretending; seasons render from the API; creating a season posts the form;
// opening a season loads its events and roster; adding a roster athlete posts
// the LINK (an athlete_id, nothing else); a duplicate roster add surfaces
// the server's message instead of a silent success; and a season's lists are
// shown only from a good read of that same season -- never after a failed
// read, and never from a late reply for a season no longer open.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import WrestlingLeagueManagementPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const SEASON = {
  season_id: 'season-1',
  season_name: 'Winter League 2026',
  starts_on: '2026-11-01',
  ends_on: null,
  status: 'planned',
  notes: '',
};

const EVENT = {
  event_id: 'event-1',
  event_name: 'Opening Duals',
  event_date: '2026-11-08',
  location: 'Main Gym',
  status: 'planned',
};

const ROSTER_ENTRY = {
  entry_id: 'entry-1',
  athlete_id: 'ath-1',
  athlete_name: 'Jordan Little',
  status: 'active',
};

function mockFetch(options: {
  capture?: { posts: Array<{ url: string; body: unknown }> };
  rosterPostStatus?: number;
  rosterPostError?: string;
  roster?: Array<Record<string, unknown>>;
  athletes?: Array<Record<string, unknown>>;
}) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      options.capture?.posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.includes('/roster') && options.rosterPostStatus) {
        return {
          ok: false,
          status: options.rosterPostStatus,
          json: async () => ({ error: options.rosterPostError }),
        } as Response;
      }
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (url.includes('/wrestling-league/seasons')) {
      return { ok: true, json: async () => ({ items: [SEASON] }) } as Response;
    }
    if (url.includes('/wrestling-league/events')) {
      return { ok: true, json: async () => ({ items: [EVENT] }) } as Response;
    }
    if (url.includes('/wrestling-league/roster')) {
      return { ok: true, json: async () => ({ items: options.roster ?? [ROSTER_ENTRY] }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: options.athletes ?? [{ athlete_id: 'ath-2', full_name: 'Casey Stone' }] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the page states the skeleton boundary instead of pretending', async () => {
  global.fetch = mockFetch({});

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });

  expect(screen.getByText(/Minimal skeleton by owner decision/)).toBeTruthy();
  expect(screen.getByText(/stay unbuilt until a real\s+league defines/)).toBeTruthy();
});

test('seasons render from the API read', async () => {
  global.fetch = mockFetch({});

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });

  expect(await screen.findByText('Winter League 2026')).toBeTruthy();
  expect(document.body.textContent).toContain('Nov 1, 2026'); // the day that was stored, not the day before
});

test('creating a season posts the form', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add season' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Season name'), { target: { value: 'Spring League' } });
    fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2027-03-01' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save season' }));
  });

  const post = capture.posts.find((entry) => entry.url.includes('/seasons'));
  expect(post).toBeTruthy();
  expect(post?.body).toEqual({ season_name: 'Spring League', starts_on: '2027-03-01', ends_on: null });
});

test('opening a season shows its events and roster; adding an athlete posts the link only', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open detail' }));
  });

  expect(await screen.findByText(/Opening Duals/)).toBeTruthy();
  expect(screen.getByText(/Jordan Little/)).toBeTruthy();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Add athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add to roster' }));
  });

  const post = capture.posts.find((entry) => entry.url.includes('/roster'));
  expect(post).toBeTruthy();
  // The link and nothing else: no name, no dob, no athlete attribute travels.
  expect(post?.body).toEqual({ season_id: 'season-1', athlete_id: 'ath-2' });
});

test('a duplicate roster add surfaces the server message', async () => {
  global.fetch = mockFetch({
    capture: { posts: [] },
    rosterPostStatus: 409,
    rosterPostError: 'This athlete is already on the season roster.',
  });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open detail' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Add athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add to roster' }));
  });

  expect(await screen.findByText('This athlete is already on the season roster.')).toBeTruthy();
});

test('a failed seasons read shows the failure, not an empty league', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/wrestling-league/seasons')) {
      return { ok: false, status: 500, json: async () => ({}) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });

  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load league seasons\./);
  expect(screen.queryByText('No seasons on record')).toBeNull();
  expect(screen.queryByText(/When a league season is planned/)).toBeNull();
});

test('a failed season-detail read shows neither an empty season nor the last season opened', async () => {
  // Season one opens cleanly; season two's detail read fails. The page used to
  // print season one's event and roster under season two -- or, with nothing
  // opened before, "No events filed" / "No athletes" -- beneath the failure.
  const SECOND = { ...SEASON, season_id: 'season-2', season_name: 'Spring League 2027' };
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/wrestling-league/seasons')) {
      return { ok: true, json: async () => ({ items: [SEASON, SECOND] }) } as Response;
    }
    if (url.includes('season_id=season-2')) {
      return { ok: false, status: 500, json: async () => ({}) } as Response;
    }
    if (url.includes('/wrestling-league/events')) {
      return { ok: true, json: async () => ({ items: [EVENT] }) } as Response;
    }
    if (url.includes('/wrestling-league/roster')) {
      return { ok: true, json: async () => ({ items: [ROSTER_ENTRY] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });

  const [openFirst] = await screen.findAllByRole('button', { name: 'Open detail' });
  await act(async () => {
    fireEvent.click(openFirst);
  });
  expect(await screen.findByText(/Opening Duals/)).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close detail' }));
  });
  const [, openSecond] = screen.getAllByRole('button', { name: 'Open detail' });
  await act(async () => {
    fireEvent.click(openSecond);
  });

  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);
  expect(screen.queryByText(/Opening Duals/)).toBeNull();
  expect(screen.queryByText(/Jordan Little/)).toBeNull();
  expect(screen.queryByText(/No events filed for this season/)).toBeNull();
  expect(screen.queryByText(/No active athletes on this season roster/)).toBeNull();
});

test('a failed first season-detail read does not say the season has no events or athletes', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/wrestling-league/seasons')) {
      return { ok: true, json: async () => ({ items: [SEASON] }) } as Response;
    }
    if (url.includes('/wrestling-league/roster')) {
      return { ok: false, status: 500, json: async () => ({}) } as Response;
    }
    if (url.includes('/wrestling-league/events')) {
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open detail' }));
  });

  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);
  expect(screen.queryByText(/No events filed for this season/)).toBeNull();
  expect(screen.queryByText(/No active athletes on this season roster/)).toBeNull();
});

const SECOND_SEASON = { ...SEASON, season_id: 'season-2', season_name: 'Spring League 2027' };
const SECOND_EVENT = { ...EVENT, event_id: 'event-2', event_name: 'Spring Opener' };
const SECOND_ENTRY = { ...ROSTER_ENTRY, entry_id: 'entry-2', athlete_id: 'ath-3', athlete_name: 'Riley Moss' };

const failed = () => ({ ok: false, status: 500, json: async () => ({}) }) as Response;
const items = (rows: unknown[]) => ({ ok: true, json: async () => ({ items: rows }) }) as Response;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

// Two seasons. Season one reads EVENT / ROSTER_ENTRY; season two either fails
// or reads SECOND_EVENT / SECOND_ENTRY. With holdFirst.on, season one's detail
// reads wait for holdFirst.release (true = succeed, false = fail).
function twoSeasonFetch(options: {
  secondDetail: 'fails' | 'succeeds';
  holdFirst?: { on: boolean; release: Promise<boolean> };
}) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') return { ok: true, json: async () => ({ item: {} }) } as Response;
    if (url.includes('/wrestling-league/seasons')) return items([SEASON, SECOND_SEASON]);
    if (url.includes('season_id=season-2')) {
      if (options.secondDetail === 'fails') return failed();
      return items(url.includes('/events') ? [SECOND_EVENT] : [SECOND_ENTRY]);
    }
    if (url.includes('season_id=season-1')) {
      if (options.holdFirst?.on && !(await options.holdFirst.release)) return failed();
      return items(url.includes('/events') ? [EVENT] : [ROSTER_ENTRY]);
    }
    return items([]);
  }) as unknown as typeof fetch;
}

async function openSeason(index: number) {
  const buttons = await screen.findAllByRole('button', { name: 'Open detail' });
  await act(async () => {
    fireEvent.click(buttons[index]);
  });
}

test('a later good read of a season shows its lists again after an earlier failed one', async () => {
  global.fetch = twoSeasonFetch({ secondDetail: 'fails' });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await openSeason(1);
  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close detail' }));
  });
  await openSeason(0);

  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(/Opening Duals/)).toBeTruthy();
  expect(screen.getByText(/Jordan Little/)).toBeTruthy();
  expect(screen.queryByText('Unable to load the season detail.')).toBeNull();
});

test('after a failed season-detail read, the lists still say so once another action clears the alert', async () => {
  // Starting the season succeeds and clears the shared alert; the detail read
  // is still the failed one, so blank lists would read as "none".
  global.fetch = twoSeasonFetch({ secondDetail: 'fails' });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await openSeason(1);
  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);

  const [, startSecond] = screen.getAllByRole('button', { name: 'Start season' });
  await act(async () => {
    fireEvent.click(startSecond);
  });

  expect(screen.queryByRole('alert')).toBeNull();
  // One line under Events, one under Roster.
  expect(screen.getAllByText('Unable to load the season detail.')).toHaveLength(2);
  expect(screen.queryByText(/No events filed for this season/)).toBeNull();
  expect(screen.queryByText(/No active athletes on this season roster/)).toBeNull();
});

test("a season's reload that lands after another season was opened is dropped (the other season failed)", async () => {
  const hold = deferred<boolean>();
  const holdFirst = { on: false, release: hold.promise };
  const fetchMock = twoSeasonFetch({ secondDetail: 'fails', holdFirst });
  global.fetch = fetchMock;

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await openSeason(0);
  expect(screen.getByText(/Opening Duals/)).toBeTruthy();

  // Adding an event reloads season one; that reload is held open.
  holdFirst.on = true;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close detail' }));
  });
  await openSeason(1);
  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);
  expect(screen.queryByText(/Opening Duals/)).toBeNull();

  // Season one's late reload now succeeds.
  await act(async () => {
    hold.resolve(true);
  });

  const calls = (fetchMock as unknown as jest.Mock).mock.calls.map(([input]) => String(input));
  expect(calls.filter((url) => url.includes('season_id=season-1'))).toHaveLength(4);
  expect(screen.getByRole('button', { name: 'Close detail' })).toBeTruthy();
  expect(screen.queryByText(/Opening Duals/)).toBeNull();
  expect(screen.queryByText(/Jordan Little/)).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/Unable to load the season detail\./);
  expect(screen.queryByText(/No events filed for this season/)).toBeNull();
  expect(screen.queryByText(/No active athletes on this season roster/)).toBeNull();
});

test.each([
  ['fails', false],
  ['succeeds', true],
])("a season's reload that lands after another season was opened is dropped (the late reload %s)", async (_label, lateOutcome) => {
  const hold = deferred<boolean>();
  const holdFirst = { on: false, release: hold.promise };
  global.fetch = twoSeasonFetch({ secondDetail: 'succeeds', holdFirst });

  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await openSeason(0);
  expect(screen.getByText(/Opening Duals/)).toBeTruthy();

  holdFirst.on = true;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close detail' }));
  });
  await openSeason(1);
  expect(screen.getByText(/Spring Opener/)).toBeTruthy();

  await act(async () => {
    hold.resolve(lateOutcome);
  });

  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(/Spring Opener/)).toBeTruthy();
  expect(screen.getByText(/Riley Moss/)).toBeTruthy();
  expect(screen.queryByText(/Opening Duals/)).toBeNull();
  expect(screen.queryByText(/Jordan Little/)).toBeNull();
  expect(screen.queryByText('Unable to load the season detail.')).toBeNull();
});

// WO-N8-03, N8-03-Q1 A: inactive roster members leave the active list and keep their history under
// Inactive; the picker offers no athlete already on this season's roster.
const INACTIVE = { entry_id: 'entry-2', athlete_id: 'ath-3', athlete_name: 'Riley Shaw', status: 'inactive' };

async function openTheSeason() {
  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open detail' }));
  });
}

test('an inactive member is listed under Inactive, not in the active roster', async () => {
  global.fetch = mockFetch({ roster: [ROSTER_ENTRY, INACTIVE] });
  await openTheSeason();

  const active = await screen.findByRole('list', { name: 'Roster' });
  expect(within(active).getByText(/Jordan Little/)).toBeTruthy();
  expect(within(active).queryByText(/Riley Shaw/)).toBeNull();
  const inactive = screen.getByRole('list', { name: 'Inactive' });
  expect(within(inactive).getByText(/Riley Shaw · inactive/)).toBeTruthy();
  // Its one control puts the member back; Mark inactive belongs to the active list only.
  expect(within(inactive).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Re-add Riley Shaw']);
});

// #1449 D1: an inactive member is put back on the roster through the same POST as a first add, so
// the server turns their row back to active and reruns every check.
test('Re-add posts the same roster link as adding an athlete, then re-reads the season and lists them as active', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  const roster: Array<Record<string, unknown>> = [ROSTER_ENTRY, INACTIVE];
  const base = mockFetch({ capture, roster });
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await (base as unknown as jest.Mock)(input, init);
    // The server turned the row back to active.
    if (init?.method === 'POST') roster[1] = { ...INACTIVE, status: 'active' };
    return response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  await openTheSeason();
  const rosterReads = () => fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('/roster?'));
  const before = rosterReads().length;

  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Re-add Riley Shaw' }));
  });

  expect(capture.posts).toEqual([
    { url: expect.stringContaining('/api/pilot/operations/wrestling-league/roster'), body: { season_id: 'season-1', athlete_id: 'ath-3' } },
  ]);
  expect(rosterReads().slice(before)).toEqual([expect.stringContaining('season_id=season-1')]);
  expect(within(screen.getByRole('list', { name: 'Roster' })).getByText(/Riley Shaw/)).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Inactive' })).toBeNull();
});

test('a refused re-add shows the server message and re-reads the season', async () => {
  global.fetch = mockFetch({
    roster: [INACTIVE],
    rosterPostStatus: 409,
    rosterPostError: 'This athlete is already on the season roster.',
  });
  await openTheSeason();
  const rosterReads = () => (global.fetch as jest.Mock).mock.calls.filter((call) => String(call[0]).includes('/roster?')).length;
  const before = rosterReads();

  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Re-add Riley Shaw' }));
  });

  expect(await screen.findByText('This athlete is already on the season roster.')).toBeTruthy();
  expect(rosterReads()).toBe(before + 1);
});

test('Re-add cannot be pressed twice while the first press is in flight', async () => {
  let release: (value: Response) => void = () => {};
  const posts: unknown[] = [];
  const reads = mockFetch({ roster: [INACTIVE] });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Promise<Response>((resolve) => { release = resolve; });
    }
    return (reads as unknown as jest.Mock)(input, init);
  }) as unknown as typeof fetch;
  await openTheSeason();

  const readd = await screen.findByRole('button', { name: 'Re-add Riley Shaw' });
  await act(async () => {
    fireEvent.click(readd);
  });
  expect((screen.getByRole('button', { name: 'Re-add Riley Shaw' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-add Riley Shaw' }));
  });
  expect(posts).toHaveLength(1);
  await act(async () => {
    release({ ok: true, json: async () => ({ item: {} }) } as Response);
  });
});

test('with every member inactive, the active list says it is empty and the history stays', async () => {
  global.fetch = mockFetch({ roster: [INACTIVE] });
  await openTheSeason();

  expect(await screen.findByText('No active athletes on this season roster.')).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Inactive' })).toBeTruthy();
});

test('the picker leaves out athletes already on the roster, active or inactive', async () => {
  global.fetch = mockFetch({
    roster: [ROSTER_ENTRY, INACTIVE],
    athletes: [
      { athlete_id: 'ath-1', full_name: 'Jordan Little' },
      { athlete_id: 'ath-2', full_name: 'Casey Stone' },
      { athlete_id: 'ath-3', full_name: 'Riley Shaw' },
    ],
  });
  await openTheSeason();

  const picker = await screen.findByLabelText('Add athlete');
  const options = within(picker).getAllByRole('option').map((option) => option.textContent);
  expect(options).toEqual(['Choose an athlete', 'Casey Stone']);
});

test('a choice made under one season is not carried into a season where that athlete is rostered', async () => {
  const capture: unknown[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      capture.push(JSON.parse(String(init.body)));
      return items([]);
    }
    if (url.includes('/wrestling-league/seasons')) return items([SEASON, SECOND_SEASON]);
    if (url.includes('/athletes/list')) {
      return items([{ athlete_id: 'ath-2', full_name: 'Casey Stone' }, { athlete_id: 'ath-3', full_name: 'Riley Moss' }]);
    }
    if (url.includes('season_id=season-2')) return items(url.includes('/events') ? [SECOND_EVENT] : [SECOND_ENTRY]);
    return items(url.includes('/events') ? [EVENT] : [ROSTER_ENTRY]);
  }) as unknown as typeof fetch;
  await act(async () => {
    render(<WrestlingLeagueManagementPage />);
  });

  await openSeason(0);
  fireEvent.change(await screen.findByLabelText('Add athlete'), { target: { value: 'ath-3' } });
  expect((screen.getByLabelText('Add athlete') as HTMLSelectElement).value).toBe('ath-3');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Close detail' }));
  });
  await openSeason(1);
  await screen.findByText(/Spring Opener/);

  expect((screen.getByLabelText('Add athlete') as HTMLSelectElement).value).toBe('');
  const add = screen.getByRole('button', { name: 'Add to roster' }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  await act(async () => {
    fireEvent.click(add);
  });
  expect(capture).toEqual([]);
});

test('after a failed season-detail read the picker offers every athlete and no Inactive list is drawn', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/wrestling-league/seasons')) return items([SEASON]);
    if (url.includes('/athletes/list')) {
      return items([{ athlete_id: 'ath-1', full_name: 'Jordan Little' }, { athlete_id: 'ath-3', full_name: 'Riley Shaw' }]);
    }
    if (url.includes('season_id=')) return failed();
    return items([]);
  }) as unknown as typeof fetch;
  await openTheSeason();

  expect(await screen.findAllByText('Unable to load the season detail.')).not.toHaveLength(0);
  expect(screen.queryByRole('list', { name: 'Inactive' })).toBeNull();
  const options = within(screen.getByLabelText('Add athlete')).getAllByRole('option').map((option) => option.textContent);
  expect(options).toEqual(['Choose an athlete', 'Jordan Little', 'Riley Shaw']);
});

// PICKERS-1 PR b (12E-F9): a roster picker that could not be read is not an empty one.
describe('PICKERS-1 a failed athlete read says so and offers a retry', () => {
  function failAthletes(mode: 'refuse' | 'reject', capture = { posts: [] as Array<{ url: string; body: unknown }> }) {
    const state = { failing: true, reads: 0, capture };
    const base = mockFetch({ capture });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/athletes/list')) {
        state.reads += 1;
        if (state.failing) {
          if (mode === 'reject') throw new TypeError('network down');
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        }
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    return state;
  }
  const openSeason = async () => {
    await act(async () => {
      render(<WrestlingLeagueManagementPage />);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Open detail' }));
    });
    await screen.findByText(/Opening Duals/);
  };

  test.each(['refuse', 'reject'] as const)('a read that %ss says the athlete list could not be read, and nothing can be added', async (how) => {
    const state = failAthletes(how);
    await openSeason();

    expect(await screen.findByText(/The athlete list could not be read\./)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add to roster' }) as HTMLButtonElement).disabled).toBe(true);
    expect(state.capture.posts).toHaveLength(0);
    // The season's own lists are read fine and are not blamed.
    expect(screen.getByText(/Jordan Little/)).toBeTruthy();
  });

  test('Try again reads the athletes again and fills the picker', async () => {
    const state = failAthletes('refuse');
    await openSeason();
    await screen.findByText(/The athlete list could not be read\./);
    state.failing = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    await waitFor(() => expect(screen.queryByText(/The athlete list could not be read\./)).toBeNull());
    expect(screen.getByRole('option', { name: 'Casey Stone' })).toBeTruthy();
  });

  test('an older read that answers after a newer one never lands over it', async () => {
    const base = mockFetch({});
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/athletes/list')) {
        calls += 1;
        if (calls === 1) return { ok: false, status: 500, json: async () => ({}) } as Response;
        if (calls === 2) {
          await gate;
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        }
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await openSeason();
    await screen.findByText(/The athlete list could not be read\./);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(screen.queryByText(/The athlete list could not be read\./)).toBeNull());
    await act(async () => {
      release();
    });
    expect(screen.queryByText(/The athlete list could not be read\./)).toBeNull();
    expect(screen.getByRole('option', { name: 'Casey Stone' })).toBeTruthy();
  });

  test('a readable list claims no failure, and the picker still leaves out athletes already on the roster', async () => {
    global.fetch = mockFetch({
      athletes: [{ athlete_id: 'ath-1', full_name: 'Jordan Little' }, { athlete_id: 'ath-2', full_name: 'Casey Stone' }],
    });
    await openSeason();
    await screen.findByRole('option', { name: 'Casey Stone' });
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.queryByRole('option', { name: 'Jordan Little' })).toBeNull();
  });
});
