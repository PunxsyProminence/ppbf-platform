/**
 * @jest-environment jsdom
 */

// Standards page. What these pin is the module's whole point: the two paths
// are visibly different, and the page tells a coach where a concern goes
// rather than leaving them to assume it lands in a file on the child.

import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviorStandardsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The client role. Null (no session) unless a test sets it; 'admin' is how
// the client carries an organization admin.
let mockRole: string | null = null;
// One object per role: the shared back link reads this through
// useSyncExternalStore, which loops on a snapshot that is new on every read.
const mockSnapshots = new Map<string, { role: string; expiresAt: number }>();
jest.mock('@/components/roleSession', () => ({
  getRoleSessionSnapshot: () => {
    if (!mockRole) return null;
    if (!mockSnapshots.has(mockRole)) mockSnapshots.set(mockRole, { role: mockRole, expiresAt: Number.MAX_SAFE_INTEGER });
    return mockSnapshots.get(mockRole);
  },
  subscribeRoleSession: () => () => {},
}));

const STANDARDS = [
  { standard_id: 's1', standard_name: 'Reset after frustration', description: 'walk it off, come back',
    recognition_kind: 'took_the_correction', active: true },
  { standard_id: 's2', standard_name: 'Look after someone new', description: '',
    recognition_kind: 'looked_after_someone_new', active: true },
];

const NOTES = [
  { note_id: 'n1', athlete_id: 'a1', athlete_name: 'Jordan P.', note_text: 'Stayed after to help re-rack the bags.',
    created_at: '2026-10-08T22:30:00.000Z' },
];

function mockFetch(capture?: { posts: unknown[] }, notesResponse?: { ok: boolean; items?: unknown[]; truncated?: boolean }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/behavior-notes')) {
      const r = notesResponse ?? { ok: true, items: NOTES };
      return { ok: r.ok, json: async () => ({ items: r.items ?? [], truncated: r.truncated }) } as Response;
    }
    if (init?.method === 'POST') {
      capture?.posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: { escalation_id: 'esc-1' } }) } as Response;
    }
    if (url.includes('/behavior-standards')) {
      return { ok: true, json: async () => ({ items: STANDARDS }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'a1', full_name: 'Jordan P.' }] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
  mockRole = null;
});

test('the page says out loud where a concern goes, and that saved notes are staff only', async () => {
  global.fetch = mockFetch();

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect(await screen.findByText(/safeguarding queue, not into a file on the athlete/i)).toBeTruthy();
  expect(screen.queryByText(/there is no behaviour log here/i)).toBeNull();
  expect(screen.getByText(/Athletes and parents do not see it/i)).toBeTruthy();
});

test('saved behaviour notes are listed with the athlete and gym date (F-070)', async () => {
  global.fetch = mockFetch();

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect(await screen.findByText('Stayed after to help re-rack the bags.')).toBeTruthy();
  const section = screen.getByTestId('behaviour-notes');
  expect(section.textContent).toContain('Jordan P.');
  expect(section.textContent).toContain('Oct 8, 2026');
});

test('no notes yet says so, and an unreadable list never claims there are none', async () => {
  global.fetch = mockFetch(undefined, { ok: true, items: [] });
  const { unmount } = render(<BehaviorStandardsPage />);
  expect(await screen.findByText(/No notes saved yet/)).toBeTruthy();
  unmount();

  global.fetch = mockFetch(undefined, { ok: false });
  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  expect(await screen.findByTestId('behaviour-notes-unreadable')).toBeTruthy();
  expect(screen.queryByText(/No notes saved yet/)).toBeNull();
});

test('posted standards show the recognition that evidences them', async () => {
  global.fetch = mockFetch();

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  // Appears both in the posted list and in the recognise picker.
  expect((await screen.findAllByText('Reset after frustration')).length).toBeGreaterThan(0);
  // The underscored vocabulary is shown in human words.
  expect(screen.getByText('took the correction')).toBeTruthy();
  expect(screen.getByText('looked after someone new')).toBeTruthy();
});

test('a concern posts to the safeguarding path with the severity the coach stated', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Athlete', { selector: '#con-athlete' }), { target: { value: 'a1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('How serious (your judgement)'), { target: { value: 'high' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'ignored a stop instruction' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send to safeguarding' }));
  });

  expect(capture.posts).toHaveLength(1);
  expect(capture.posts[0]).toMatchObject({
    action: 'raise_concern', athlete_id: 'a1', severity: 'high', reason: 'ignored a stop instruction',
  });
});

test('a concern with no reason is refused before it reaches the server', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  await act(async () => {
    fireEvent.change(await screen.findByLabelText('Athlete', { selector: '#con-athlete' }), { target: { value: 'a1' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send to safeguarding' }));
  });

  expect(capture.posts).toHaveLength(0);
  expect(screen.getByText(/needs an athlete and a reason in your own words/i)).toBeTruthy();
});

test('a failed standards read says so and never claims no standards are posted', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/behavior-standards')) {
      return { ok: false, status: 500, json: async () => ({}) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect(await screen.findByTestId('standards-unreadable')).toBeTruthy();
  expect(screen.queryByText(/No standards posted yet/i)).toBeNull();
});

test('an athlete list that fails does not mark standards that loaded as unreadable', async () => {
  const base = mockFetch();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/athletes/list')) throw new TypeError('Failed to fetch');
    return base(input, init);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect((await screen.findAllByText('Reset after frustration')).length).toBeGreaterThan(0);
  expect(screen.queryByTestId('standards-unreadable')).toBeNull();
});

// Issue #1445 (OD-2026-10-07-010): the organization admin posts the gym's
// standards through the existing post_standard write. A coach sees no form.

test('an organization admin posts a standard once, however fast the button is pressed, and the list is re-read', async () => {
  mockRole = 'admin';
  const posts: unknown[] = [];
  let reads = 0;
  let finishPost: (() => void) | null = null;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      await new Promise<void>((resolve) => { finishPost = resolve; });
      return { ok: true, json: async () => ({ item: { standard_id: 's3' } }) } as Response;
    }
    if (url.includes('/behavior-standards')) {
      reads += 1;
      return { ok: true, json: async () => ({ items: STANDARDS }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  fireEvent.change(await screen.findByLabelText('Standard name'), { target: { value: '  Shake hands after sparring ' } });
  fireEvent.change(screen.getByLabelText('Recognition that evidences it'), { target: { value: 'good_partner' } });
  fireEvent.change(screen.getByLabelText('Description (optional)'), { target: { value: 'every round' } });

  const button = screen.getByRole('button', { name: 'Post standard' });
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(posts).toEqual([{
    action: 'post_standard',
    standard_name: 'Shake hands after sparring',
    recognition_kind: 'good_partner',
    description: 'every round',
  }]);
  const readsBefore = reads;
  await act(async () => {
    finishPost?.();
  });

  expect(await screen.findByText('Standard posted.')).toBeTruthy();
  expect(reads).toBe(readsBefore + 1);
  expect((screen.getByLabelText('Standard name') as HTMLInputElement).value).toBe('');
});

test('a coach sees no posting form and no retire control', async () => {
  mockRole = 'coach';
  global.fetch = mockFetch();

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect((await screen.findAllByText('Reset after frustration')).length).toBeGreaterThan(0);
  expect(screen.queryByText('Post a standard')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Retire/ })).toBeNull();
  // The coach's own two paths are unchanged.
  expect(screen.getByRole('button', { name: 'Record recognition' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send to safeguarding' })).toBeTruthy();
});

test('with no standards posted yet, the organization admin still gets the form', async () => {
  mockRole = 'admin';
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ items: [] }) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });

  expect(await screen.findByText(/No standards posted yet/i)).toBeTruthy();
  expect(screen.getByText('Post a standard')).toBeTruthy();
});

test('a post without a name or a recognition sends nothing and says what is missing', async () => {
  mockRole = 'admin';
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  fireEvent.change(await screen.findByLabelText('Standard name'), { target: { value: 'Shake hands' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Post standard' }));
  });

  expect(capture.posts).toHaveLength(0);
  expect(screen.getByText(/needs a name and the recognition that evidences it/i)).toBeTruthy();
});

test('a post the server refuses shows the server reason and keeps what was typed', async () => {
  mockRole = 'admin';
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return { ok: false, status: 403, json: async () => ({ error: 'Forbidden: role not allowed' }) } as Response;
    }
    if (String(input).includes('/behavior-standards')) {
      return { ok: true, json: async () => ({ items: STANDARDS }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  fireEvent.change(await screen.findByLabelText('Standard name'), { target: { value: 'Shake hands' } });
  fireEvent.change(screen.getByLabelText('Recognition that evidences it'), { target: { value: 'good_partner' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Post standard' }));
  });

  expect(screen.getByText('Forbidden: role not allowed')).toBeTruthy();
  expect(screen.queryByText('Standard posted.')).toBeNull();
  expect((screen.getByLabelText('Standard name') as HTMLInputElement).value).toBe('Shake hands');
});

test('the organization admin retires a standard through retire_standard', async () => {
  mockRole = 'admin';
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  fireEvent.change(await screen.findByLabelText('Standard', { selector: '#rec-standard' }), { target: { value: 's1' } });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Retire Reset after frustration' }));
  });

  expect((screen.getByLabelText('Standard', { selector: '#rec-standard' }) as HTMLSelectElement).value).toBe('');
  expect(capture.posts).toEqual([{ action: 'retire_standard', standard_id: 's1' }]);
  expect(await screen.findByText(/Standard retired/)).toBeTruthy();
});

test('a partial notes list says it is partial (F-070 review)', async () => {
  global.fetch = mockFetch(undefined, { ok: true, items: NOTES, truncated: true });
  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  expect(await screen.findByTestId('behaviour-notes-truncated')).toBeTruthy();
  expect(screen.getByText(/Showing the newest 1 notes\. Older notes are kept and are not listed here\./)).toBeTruthy();
});

test('a complete notes list shows no partial-list sentence', async () => {
  global.fetch = mockFetch();
  await act(async () => {
    render(<BehaviorStandardsPage />);
  });
  await screen.findByText('Stayed after to help re-rack the bags.');
  expect(screen.queryByTestId('behaviour-notes-truncated')).toBeNull();
});

// RECOG-RETRY: one id per intended recognition, reused until it is confirmed.
describe('a retried recognition', () => {
  const realCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  let made = 0;

  beforeEach(() => {
    made = 0;
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { randomUUID: () => `00000000-0000-4000-8000-00000000000${(made += 1)}` },
    });
  });
  afterEach(() => {
    if (realCrypto) Object.defineProperty(globalThis, 'crypto', realCrypto);
    else delete (globalThis as { crypto?: unknown }).crypto;
  });

  // `lost` posts reach the server but their reply never reaches the page.
  async function renderPage(lost: number) {
    const posts: Array<Record<string, unknown>> = [];
    const base = mockFetch();
    const roster = [{ athlete_id: 'a1', full_name: 'Test One' }, { athlete_id: 'a2', full_name: 'Test Two' }];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/athletes/list')) {
        return { ok: true, json: async () => ({ items: roster }) } as Response;
      }
      if (init?.method !== 'POST') return base(input, init);
      posts.push(JSON.parse(String(init.body)));
      if (posts.length <= lost) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => ({ item: { recognition_id: 'rec-1' } }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<BehaviorStandardsPage />);
    });
    return posts;
  }

  async function fill(note: string, athlete = 'a1', standard = 's1') {
    fireEvent.change(await screen.findByLabelText('Standard', { selector: '#rec-standard' }), { target: { value: standard } });
    fireEvent.change(screen.getByLabelText('Athlete', { selector: '#rec-athlete' }), { target: { value: athlete } });
    fireEvent.change(screen.getByLabelText('What happened (optional)'), { target: { value: note } });
  }

  const press = () => act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record recognition' }));
  });

  test('sends the same id after a lost reply, and a new one for the next recognition', async () => {
    const posts = await renderPage(1);
    await fill('came back');
    await press();
    expect(screen.queryByText(/Recognition recorded/)).toBeNull();
    await press();
    expect(await screen.findByText(/Recognition recorded/)).toBeTruthy();

    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({
      action: 'recognize', standard_id: 's1', athlete_id: 'a1', note: 'came back',
      recognition_id: '00000000-0000-4000-8000-000000000001',
    });
    expect(posts[1]).toEqual(posts[0]);

    // The same words again, after a confirmed save, are a new recognition.
    await fill('came back');
    await press();
    expect(posts[2].recognition_id).toBe('00000000-0000-4000-8000-000000000002');
  });

  test('a changed note is a different send with its own id', async () => {
    const posts = await renderPage(1);
    await fill('came back');
    await press();
    await fill('came back twice');
    await press();
    expect(posts[1].recognition_id).not.toBe(posts[0].recognition_id);
  });

  test('a stray space around the note is the same send', async () => {
    const posts = await renderPage(1);
    await fill('came back');
    await press();
    await fill(' came back ');
    await press();
    expect(posts[1]).toEqual(posts[0]);
  });

  test('another athlete or standard gets its own id, and the first one is still kept for its retry', async () => {
    const posts = await renderPage(1);
    await fill('came back', 'a1');
    await press(); // lost
    await fill('came back', 'a2');
    await press();
    await fill('came back', 'a1', 's2');
    await press();
    await fill('came back', 'a1');
    await press(); // the retry of the first

    expect(new Set(posts.slice(0, 3).map((p) => p.recognition_id)).size).toBe(3);
    expect(posts[3]).toEqual(posts[0]);
  });

  // No randomUUID (it needs a secure context). All ones and all zeros pin the
  // version and variant bits; the counting octets pin every octet's place.
  test.each([
    ['all 255', () => 0xff, 'ffffffff-ffff-4fff-bfff-ffffffffffff'],
    ['all 0', () => 0x00, '00000000-0000-4000-8000-000000000000'],
    ['0 to 15', (i: number) => i, '00010203-0405-4607-8809-0a0b0c0d0e0f'],
  ])('without randomUUID, octets %s make a version 4 id, kept for the retry', async (_label, octet, id) => {
    const getRandomValues = jest.fn((octets: Uint8Array) => {
      octets.forEach((_, i) => { octets[i] = octet(i); });
      return octets;
    });
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues } });
    const posts = await renderPage(1);
    await fill('came back');
    await press(); // lost
    await press();
    expect(await screen.findByText(/Recognition recorded/)).toBeTruthy();

    expect(posts).toHaveLength(2);
    expect(posts[0].recognition_id).toBe(id);
    // The server's UUID_PATTERN (app/api/pilot/coach/behavior-standards/route.ts).
    expect(posts[0].recognition_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(posts[1]).toEqual(posts[0]);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  test('a send that cannot go out takes down the last success notice', async () => {
    const posts = await renderPage(0);
    await fill('came back');
    await press();
    expect(await screen.findByText(/Recognition recorded/)).toBeTruthy();

    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    await fill('came back again');
    await press();
    expect(screen.queryByText(/Recognition recorded/)).toBeNull();
    expect(screen.getByText('Unable to record the recognition.')).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  test.each([
    ['crypto has neither maker', {}],
    ['there is no crypto at all', undefined],
  ])('sends nothing and shows the error line when %s', async (_label, value) => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value });
    const posts = await renderPage(0);
    await fill('came back');
    await press();

    expect(screen.getByText('Unable to record the recognition.')).toBeTruthy();
    expect(screen.queryByText(/Recognition recorded/)).toBeNull();
    expect(posts).toHaveLength(0);
    // The form keeps what was typed.
    expect((screen.getByLabelText('What happened (optional)') as HTMLInputElement).value).toBe('came back');
  });
});
