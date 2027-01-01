/**
 * @jest-environment jsdom
 */

// The external-competition skeleton page (owner decision 2026-08-15:
// deliberately skeletal). What these pin: the page states its own limits
// instead of pretending; competitions render from the API; creating one
// posts the form; opening a competition loads its entries; adding an entry
// posts the LINK (an athlete_id, nothing else); and a duplicate entry
// surfaces the server's message instead of a silent success.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import ExternalCompetitionPlatformPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const COMPETITION = {
  competition_id: 'comp-1',
  competition_name: 'Regional Open 2026',
  competition_date: '2026-12-05',
  location: 'Pittsburgh',
  sanctioning_body: 'USA Boxing',
  status: 'planned',
  notes: '',
};

const ENTRY = {
  entry_id: 'entry-1',
  athlete_id: 'ath-1',
  athlete_name: 'Jordan Little',
  status: 'entered',
  result: null,
  lesson_note: '',
};

function mockFetch(options: {
  capture?: { posts: Array<{ url: string; body: unknown }> };
  entryPostStatus?: number;
  entryPostError?: string;
  failCompetitions?: boolean;
  failEntries?: boolean;
  entries?: Array<Record<string, unknown>>;
  /** What the entry list reads once an entry POST has been answered, kept or refused. */
  entriesAfterPost?: Array<Record<string, unknown>>;
  /** Holds every entry POST until it resolves. */
  postGate?: Promise<void>;
}) {
  let posted = false;
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH') {
      options.capture?.posts.push({ url, body: JSON.parse(String(init.body)) });
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (init?.method === 'POST') {
      options.capture?.posts.push({ url, body: JSON.parse(String(init.body)) });
      if (url.includes('/entries') && options.postGate) await options.postGate;
      if (url.includes('/entries')) posted = true;
      if (url.includes('/entries') && options.entryPostStatus) {
        return {
          ok: false,
          status: options.entryPostStatus,
          json: async () => ({ error: options.entryPostError }),
        } as Response;
      }
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (url.includes('/external-competition/competitions')) {
      if (options.failCompetitions) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, json: async () => ({ items: [COMPETITION] }) } as Response;
    }
    if (url.includes('/external-competition/entries')) {
      if (options.failEntries) return { ok: false, status: 500, json: async () => ({}) } as Response;
      const items = posted && options.entriesAfterPost ? options.entriesAfterPost : options.entries ?? [ENTRY];
      return { ok: true, json: async () => ({ items }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-2', full_name: 'Casey Stone' }] }) } as Response;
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
    render(<ExternalCompetitionPlatformPage />);
  });

  expect(screen.getByText(/Minimal skeleton by owner decision/)).toBeTruthy();
  expect(screen.getByText(/stay unbuilt until real competitions define/)).toBeTruthy();
});

test('competitions render from the API read', async () => {
  global.fetch = mockFetch({});

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });

  expect(await screen.findByText('Regional Open 2026')).toBeTruthy();
  expect(document.body.textContent).toContain('Dec 5, 2026'); // the day that was stored, not the day before
});

test('a failed competitions read never says there are none on record', async () => {
  global.fetch = mockFetch({ failCompetitions: true });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });

  expect(await screen.findByText('Could not load competitions')).toBeTruthy();
  expect(screen.queryByText('No competitions on record')).toBeNull();
});

test('a failed entry-list read never says no athletes are entered', async () => {
  global.fetch = mockFetch({ failEntries: true });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
  });

  expect(await screen.findByText(/entry list could not be loaded/)).toBeTruthy();
  expect(screen.queryByText('No athletes entered.')).toBeNull();
});

test('creating a competition posts the form', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add competition' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Competition name'), { target: { value: 'State Finals' } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2027-02-20' } });
    fireEvent.change(screen.getByLabelText('Sanctioning body (optional)'), { target: { value: 'USA Boxing' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save competition' }));
  });

  const post = capture.posts.find((entry) => entry.url.includes('/competitions'));
  expect(post).toBeTruthy();
  expect(post?.body).toEqual({
    competition_name: 'State Finals',
    competition_date: '2027-02-20',
    location: '',
    sanctioning_body: 'USA Boxing',
  });
});

test('opening a competition shows its entries; adding one posts the link only', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
  });

  expect(await screen.findByText(/Jordan Little/)).toBeTruthy();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Enter athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  });

  const post = capture.posts.find((entry) => entry.url.includes('/entries'));
  expect(post).toBeTruthy();
  // The link and nothing else: no name, no dob, no athlete attribute travels.
  expect(post?.body).toEqual({ competition_id: 'comp-1', athlete_id: 'ath-2' });
});

test('a duplicate entry surfaces the server message', async () => {
  global.fetch = mockFetch({
    capture: { posts: [] },
    entryPostStatus: 409,
    entryPostError: 'This athlete is already entered in this competition.',
  });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Enter athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  });

  expect(await screen.findByText('This athlete is already entered in this competition.')).toBeTruthy();
});

test('a loss cannot leave the page without its lesson; with one it posts the result', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture });

  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Record result' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'lost' } });
  });
  // The lesson label announces the rule before it fires.
  expect(screen.getByText(/required — a loss without a lesson is refused/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  });
  expect(capture.posts.filter((entry) => entry.url.includes('/entries'))).toHaveLength(0);
  expect(screen.getByText(/A loss cannot be recorded without its lesson/)).toBeTruthy();

  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Lesson/), { target: { value: 'kept dropping the right hand' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
  });
  const patch = capture.posts.find((entry) => entry.url.includes('/entries'));
  expect(patch?.body).toMatchObject({ entry_id: 'entry-1', result: 'lost', lesson_note: 'kept dropping the right hand' });
});

// WO-N8-03: a withdrawn athlete is not shown as a competitor. They leave the Entries list and keep
// their history under Withdrawn; Re-enter goes back through the same entry POST, so every existing
// check runs again.
const WITHDRAWN = {
  entry_id: 'entry-2',
  athlete_id: 'ath-3',
  athlete_name: 'Riley Shaw',
  status: 'withdrawn',
  result: 'lost',
  lesson_note: 'Keep the hands up late.',
};

async function openEntries() {
  await act(async () => {
    render(<ExternalCompetitionPlatformPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
  });
}

test('a withdrawn entry is listed under Withdrawn with its history, not among the entered', async () => {
  global.fetch = mockFetch({ entries: [ENTRY, WITHDRAWN] });
  await openEntries();

  const entered = await screen.findByRole('list', { name: 'Entries' });
  expect(within(entered).getByText(/Jordan Little/)).toBeTruthy();
  expect(within(entered).queryByText(/Riley Shaw/)).toBeNull();

  const withdrawn = screen.getByRole('list', { name: 'Withdrawn' });
  expect(within(withdrawn).getByText(/Riley Shaw · withdrawn/)).toBeTruthy();
  expect(within(withdrawn).getByText('lost')).toBeTruthy();
  // A loss is a result on record, not a warning (lane U1, SC2-3).
  expect(within(withdrawn).getByText('lost').closest('.badge')?.className).toContain('badge--filed');
  expect(within(withdrawn).getByText('Lesson: Keep the hands up late.')).toBeTruthy();
  // Not a competitor: no result or withdraw actions on the withdrawn row.
  expect(within(withdrawn).queryByRole('button', { name: /record result|correct result|withdraw/i })).toBeNull();
});

test('with every entry withdrawn, the page says no athletes are entered and keeps the history', async () => {
  global.fetch = mockFetch({ entries: [WITHDRAWN] });
  await openEntries();

  expect(await screen.findByText('No athletes entered.')).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Withdrawn' })).toBeTruthy();
});

test('Re-enter posts the same entry link as adding an athlete', async () => {
  const capture = { posts: [] as Array<{ url: string; body: unknown }> };
  global.fetch = mockFetch({ capture, entries: [WITHDRAWN] });
  await openEntries();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-enter' }));
  });

  expect(capture.posts).toEqual([
    {
      url: expect.stringContaining('/api/pilot/operations/external-competition/entries'),
      body: { competition_id: 'comp-1', athlete_id: 'ath-3' },
    },
  ]);
});

test('a refused re-entry shows the server message and the row stays withdrawn', async () => {
  global.fetch = mockFetch({ entries: [WITHDRAWN], entryPostStatus: 403, entryPostError: 'Medical clearance is not current.' });
  await openEntries();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-enter' }));
  });

  expect(await screen.findByText('Medical clearance is not current.')).toBeTruthy();
  expect(within(screen.getByRole('list', { name: 'Withdrawn' })).getByText(/Riley Shaw · withdrawn/)).toBeTruthy();
});

test('a kept re-entry moves the athlete back to Entries', async () => {
  global.fetch = mockFetch({ entries: [WITHDRAWN], entriesAfterPost: [{ ...WITHDRAWN, status: 'entered', result: null, lesson_note: '' }] });
  await openEntries();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-enter' }));
  });

  expect(within(await screen.findByRole('list', { name: 'Entries' })).getByText(/Riley Shaw/)).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Withdrawn' })).toBeNull();
});

test('a refused re-entry re-reads the list, so a row another screen re-entered leaves Withdrawn', async () => {
  global.fetch = mockFetch({
    entries: [WITHDRAWN],
    entriesAfterPost: [{ ...WITHDRAWN, status: 'entered' }],
    entryPostStatus: 409,
    entryPostError: 'This athlete is already entered in this competition.',
  });
  await openEntries();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-enter' }));
  });

  expect(await screen.findByText('This athlete is already entered in this competition.')).toBeTruthy();
  expect(within(screen.getByRole('list', { name: 'Entries' })).getByText(/Riley Shaw/)).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Withdrawn' })).toBeNull();
});

test('Re-enter cannot be pressed twice while the first press is in flight', async () => {
  let open: () => void = () => {};
  const postGate = new Promise<void>((resolve) => { open = resolve; });
  global.fetch = mockFetch({ entries: [WITHDRAWN], postGate });
  await openEntries();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Re-enter' }));
  });
  expect((screen.getByRole('button', { name: 'Re-enter' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    open();
  });
});

// WRONGREC-1 (12E-F2): every entry is one athlete's. A result and lesson typed
// for one athlete are never recorded on another's entry, and an entry list
// read for one competition never stands under another.
describe('WRONGREC-1 a result belongs to the entry it was typed for', () => {
  const FIRST = { ...ENTRY, entry_id: 'entry-a', athlete_id: 'ath-a', athlete_name: 'First Athlete' };
  const SECOND = { ...ENTRY, entry_id: 'entry-b', athlete_id: 'ath-b', athlete_name: 'Second Athlete' };

  function rowOf(name: string) {
    return screen.getByText(new RegExp(`^${name} ·`)).closest('li') as HTMLElement;
  }

  async function typeLossFor(name: string) {
    await act(async () => {
      fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Record result' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'lost' } });
      fireEvent.change(screen.getByLabelText(/Lesson/), { target: { value: 'Lesson for the first athlete' } });
    });
  }

  test('WRONGREC-1 opening another entry\'s form shows it empty and records nothing of the first', async () => {
    const capture = { posts: [] as Array<{ url: string; body: unknown }> };
    global.fetch = mockFetch({ capture, entries: [FIRST, SECOND] });
    await openEntries();
    await typeLossFor('First Athlete');

    await act(async () => {
      fireEvent.click(within(rowOf('Second Athlete')).getByRole('button', { name: 'Record result' }));
    });
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).toBe('won');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    const patch = capture.posts.find((entry) => entry.url.includes('/entries'));
    expect(patch?.body).toEqual({ entry_id: 'entry-b', result: 'won', lesson_note: '' });
  });

  test('WRONGREC-1 Cancel empties the form', async () => {
    global.fetch = mockFetch({ entries: [FIRST, SECOND] });
    await openEntries();
    await typeLossFor('First Athlete');
    await act(async () => {
      fireEvent.click(within(rowOf('First Athlete')).getByRole('button', { name: 'Cancel' }));
    });
    await act(async () => {
      fireEvent.click(within(rowOf('Second Athlete')).getByRole('button', { name: 'Record result' }));
    });
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).toBe('won');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('');
  });

  test('WRONGREC-1 while a result and its re-read are out, the competition cannot be switched', async () => {
    const OTHER_COMPETITION = { ...COMPETITION, competition_id: 'comp-2', competition_name: 'Second Open' };
    let releaseLateRead: () => void = () => {};
    const lateRead = new Promise<void>((resolve) => { releaseLateRead = resolve; });
    let patched = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH') {
        patched = true;
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (url.includes('/external-competition/competitions')) {
        return { ok: true, json: async () => ({ items: [COMPETITION, OTHER_COMPETITION] }) } as Response;
      }
      if (url.includes('/external-competition/entries')) {
        if (url.includes('comp-2')) return { ok: true, json: async () => ({ items: [SECOND] }) } as Response;
        // The first competition's re-read after its write answers late.
        if (patched) await lateRead;
        return { ok: true, json: async () => ({ items: [FIRST] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<ExternalCompetitionPlatformPage />);
    });
    const [openFirst] = await screen.findAllByRole('button', { name: 'Open entries' });
    await act(async () => {
      fireEvent.click(openFirst!);
    });
    await screen.findByText(/^First Athlete ·/);
    await act(async () => {
      fireEvent.click(within(rowOf('First Athlete')).getByRole('button', { name: 'Record result' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    // Its answer and re-read land under the competition they were for.
    expect((screen.getByRole('button', { name: 'Close entries' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Open entries' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      releaseLateRead();
      await lateRead;
    });
    expect((screen.getByRole('button', { name: 'Open entries' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close entries' }));
    });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Open entries' })[1]!);
    });
    expect(await screen.findByText(/^Second Athlete ·/)).toBeTruthy();
    expect(screen.queryByText(/^First Athlete ·/)).toBeNull();
  });
});

// RESULT-1 (24D-F9, 12E-F3): Correct result opens with the stored result and
// lesson, so correcting one field never changes another.
describe('RESULT-1 Correct result opens with the stored result', () => {
  const LOST = { ...ENTRY, entry_id: 'entry-l', athlete_name: 'Lost Athlete', result: 'lost', lesson_note: 'Dropped my guard' };
  const OTHER = { ...ENTRY, entry_id: 'entry-o', athlete_name: 'Other Athlete' };

  function rowOf(name: string) {
    return screen.getByText(new RegExp(`^${name} ·`)).closest('li') as HTMLElement;
  }

  async function openCorrect(entries: Array<Record<string, unknown>>, name: string) {
    const capture = { posts: [] as Array<{ url: string; body: unknown }> };
    global.fetch = mockFetch({ capture, entries });
    await openEntries();
    await act(async () => {
      fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Correct result' }));
    });
    return capture;
  }

  const patchBody = (capture: { posts: Array<{ url: string; body: unknown }> }) =>
    capture.posts.find((entry) => entry.url.includes('/entries'))?.body;

  test('Correct result opens as the stored loss with its lesson', async () => {
    await openCorrect([LOST], 'Lost Athlete');
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).toBe('lost');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('Dropped my guard');
  });

  test('fixing only the lesson keeps the loss', async () => {
    const capture = await openCorrect([LOST], 'Lost Athlete');
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Lesson/), { target: { value: 'Keep the guard up' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    expect(patchBody(capture)).toEqual({ entry_id: 'entry-l', result: 'lost', lesson_note: 'Keep the guard up' });
  });

  test('fixing only the result keeps the lesson', async () => {
    const capture = await openCorrect([LOST], 'Lost Athlete');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'draw' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    });
    expect(patchBody(capture)).toEqual({ entry_id: 'entry-l', result: 'draw', lesson_note: 'Dropped my guard' });
  });

  test('an unreadable stored result says so, is not Won, and cannot be recorded', async () => {
    const capture = await openCorrect([{ ...LOST, result: 'mystery' }], 'Lost Athlete');
    expect(screen.getByRole('alert').textContent).toContain('could not be read');
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).not.toBe('won');
    expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(true);
    expect(patchBody(capture)).toBeUndefined();
  });

  test('a null result keeps a stored lesson instead of blanking it', async () => {
    const capture = { posts: [] as Array<{ url: string; body: unknown }> };
    global.fetch = mockFetch({ capture, entries: [{ ...OTHER, lesson_note: 'Earlier note' }] });
    await openEntries();
    await act(async () => {
      fireEvent.click(within(rowOf('Other Athlete')).getByRole('button', { name: 'Record result' }));
    });
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('Earlier note');
  });

  test('an unreadable result keeps its lesson, and picking a result clears the alert and enables Record', async () => {
    await openCorrect([{ ...LOST, result: 'mystery' }], 'Lost Athlete');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('Dropped my guard');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Result'), { target: { value: 'lost' } });
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('Cancel after Correct empties the form for the next entry', async () => {
    await openCorrect([LOST, OTHER], 'Lost Athlete');
    await act(async () => {
      fireEvent.click(within(rowOf('Lost Athlete')).getByRole('button', { name: 'Cancel' }));
    });
    await act(async () => {
      fireEvent.click(within(rowOf('Other Athlete')).getByRole('button', { name: 'Record result' }));
    });
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).toBe('won');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('');
  });

  test('the corrected form does not carry to another entry', async () => {
    await openCorrect([LOST, OTHER], 'Lost Athlete');
    await act(async () => {
      fireEvent.click(within(rowOf('Other Athlete')).getByRole('button', { name: 'Record result' }));
    });
    expect((screen.getByLabelText('Result') as HTMLSelectElement).value).toBe('won');
    expect((screen.getByLabelText(/Lesson/) as HTMLInputElement).value).toBe('');
  });
});

// PICKERS-1 PR b (12E-F9): an entry picker that could not be read is not an empty one.
describe('PICKERS-1 a failed athlete read says so and offers a retry', () => {
  function failAthletes(mode: 'refuse' | 'reject', capture = { posts: [] as Array<{ url: string; body: unknown }> }) {
    const state = { failing: true, capture };
    const base = mockFetch({ capture });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/athletes/list') && state.failing) {
        if (mode === 'reject') throw new TypeError('network down');
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    return state;
  }
  const openEntries = async () => {
    await act(async () => {
      render(<ExternalCompetitionPlatformPage />);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Open entries' }));
    });
    await screen.findByText(/Jordan Little/);
  };

  test.each(['refuse', 'reject'] as const)('a read that %ss says the athlete list could not be read, and no entry can be added', async (how) => {
    const state = failAthletes(how);
    await openEntries();

    expect(await screen.findByText(/The athlete list could not be read\./)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add entry' }) as HTMLButtonElement).disabled).toBe(true);
    expect(state.capture.posts).toHaveLength(0);
    // The competition's own entries read fine and are not blamed.
    expect(screen.getByText(/Jordan Little/)).toBeTruthy();
  });

  test('Try again reads the athletes again and fills the picker', async () => {
    const state = failAthletes('refuse');
    await openEntries();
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
    await openEntries();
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

  test('a readable list claims no failure', async () => {
    global.fetch = mockFetch({});
    await openEntries();
    await screen.findByRole('option', { name: 'Casey Stone' });
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});
