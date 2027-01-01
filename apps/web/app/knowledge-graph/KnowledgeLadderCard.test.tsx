/**
 * @jest-environment jsdom
 */

// SHADOW U3: every state and reason code the knowledge ladder reader can return has words on the knowledge page, an
// unrecognised one falls back to a plain sentence, and without a `ladder` in the answer the page is as it was.

import { useSyncExternalStore, type ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';

import KnowledgeGraphPage from './page';
import { clearRoleSession, createPersistentRoleSession, getRoleSessionSnapshot, ROLE_SESSION_TTL_MS, subscribeRoleSession } from '@/components/roleSession';
import { resetSessionChangedForTests } from '@/src/lib/sessionChanged';
import KnowledgeLadderCard, { LADDER_REASON_SENTENCES, ladderSubjects } from './KnowledgeLadderCard';
import { KNOWLEDGE_LADDER_REASONS, type KnowledgeLadderState } from '@/src/server/pilot/knowledgeLadderReader';

// The reader's reason list is the source of truth; its database module does not load under jsdom.
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn() }));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function record(overrides: Partial<KnowledgeLadderState> = {}): KnowledgeLadderState {
  return {
    snapshot_id: 's1',
    policy_kind: 'pattern_formation',
    athlete_id: 'ath-1',
    behaviour_key: 'drops_lead_hand',
    tier: 'established',
    pattern_snapshot_id: null,
    intervention_id: null,
    outcome_id: null,
    counted: true,
    reasons: [],
    created_at: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

const card = (...items: KnowledgeLadderState[]) => render(<KnowledgeLadderCard subject={ladderSubjects(items)[0]} />);

// The words are written out here, not read from the component, so swapped or reworded sentences fail.
const COUNTED = 'It is established: the latest saved record, under rules still in use.';
const UNKNOWN = 'It is not counted, for a reason this page does not recognise.';
const SENTENCES: ReadonlyArray<readonly [KnowledgeLadderState['reasons'][number], string]> = [
  ['TIER_NOT_ESTABLISHED', 'The saved record is below the Established level.'],
  ['SUPERSEDED', 'A later record has replaced this one.'],
  ['NEWER_SNAPSHOT', 'There is a newer record of this behaviour.'],
  ['PATTERN_BAR_NOT_IN_FORCE', 'The gym rule it was judged by is no longer in use.'],
  ['CALIBRATION_BAR_NOT_IN_FORCE', 'The coach agreement rule it needs is missing or no longer in use.'],
  ['NOT_IN_CONTEXT', 'It did not pass the final check, and no reason was found.'],
  ['LESSON_BAR_HELD', 'Lessons are not counted yet, because the rule for judging them is not in place.'],
];

/** Every sentence line the card shows, level included. */
const lines = () => Array.from(screen.getByRole('group').querySelectorAll('p')).map((line) => line.textContent);

test('every reason code the reader can return has exactly its own sentence', () => {
  expect(SENTENCES.map(([reason]) => reason).sort()).toEqual([...KNOWLEDGE_LADDER_REASONS].sort());
  expect(Object.keys(LADDER_REASON_SENTENCES).sort()).toEqual([...KNOWLEDGE_LADDER_REASONS].sort());
  for (const [reason, sentence] of SENTENCES) {
    const { unmount } = card(record({ counted: false, reasons: [reason] }));
    expect([reason, ...lines()]).toEqual([reason, 'Level: Established', sentence]);
    expect(screen.getByRole('group', { name: 'Pattern' }).textContent).toContain('Pattern: Not counted');
    unmount();
  }
});

test('a counted record says so, with its level, and several reasons are all shown', () => {
  const first = card(record());
  expect(screen.getByRole('group', { name: 'Pattern' }).textContent).toContain('Pattern: Counted');
  expect(lines()).toEqual(['Level: Established', COUNTED]);
  expect(screen.getByRole('article', { name: 'drops lead hand athlete / ath-1' })).toBeTruthy();
  first.unmount();

  card(record({ counted: false, tier: 'emerging', reasons: ['TIER_NOT_ESTABLISHED', 'SUPERSEDED'] }));
  expect(lines()).toEqual(['Level: Emerging', SENTENCES[0][1], SENTENCES[1][1]]);
});

test('each level, no level, and values this page does not know', () => {
  for (const [tier, words] of [['pattern', 'Level: Pattern'], [null, 'Level: None'], ['constructor', 'Level: Unknown']] as const) {
    const { unmount } = card(record({ tier: tier as KnowledgeLadderState['tier'], counted: false, reasons: ['TIER_NOT_ESTABLISHED'] }));
    expect(lines()[0]).toBe(words);
    unmount();
  }
  for (const reasons of [['SOMETHING_NEW'], ['toString'], []]) {
    const { unmount } = card(record({ counted: false, reasons: reasons as KnowledgeLadderState['reasons'] }));
    expect(lines()).toEqual(['Level: Established', UNKNOWN]);
    unmount();
  }
});

test('one entry per athlete and behaviour: the newest pattern record, with its lesson beside it', () => {
  const subjects = ladderSubjects([
    record({ snapshot_id: 'l1', policy_kind: 'athlete_lesson', tier: null, counted: false, reasons: ['LESSON_BAR_HELD'] }),
    record({ snapshot_id: 'new' }),
    record({ snapshot_id: 'old', counted: false, reasons: ['SUPERSEDED'] }),
    record({ snapshot_id: 'other', athlete_id: 'ath-2' }),
  ]);
  expect(subjects.map((subject) => [subject.athleteId, subject.pattern?.snapshot_id, subject.lesson?.snapshot_id ?? null]))
    .toEqual([['ath-1', 'new', 'l1'], ['ath-2', 'other', null]]);
  render(<KnowledgeLadderCard subject={subjects[0]} />);
  const lesson = screen.getByRole('group', { name: 'Lesson' });
  expect(lesson.textContent).toContain('Lesson: Not counted');
  expect(lesson.textContent).toContain(SENTENCES[6][1]);
  expect(lesson.textContent).not.toContain('Level:');
});

function answer(body: Record<string, unknown>) {
  global.fetch = jest.fn(async (url: unknown) => (
    String(url).includes('/api/pilot/shadow/knowledge-projection')
      ? ({ ok: true, json: async () => ({ ok: true, items: [], ...body }) } as Response)
      : ({ ok: true, json: async () => ({ authenticated: true, role: 'coach' }) } as Response)
  )) as unknown as typeof fetch;
}

test('the page shows the ladder in the Pattern stream and counts it among the nodes shown', async () => {
  answer({ ladder: { items: [record()], truncated: false } });
  const { container } = render(<KnowledgeGraphPage />);

  await waitFor(() => expect(screen.getByText(COUNTED)).toBeTruthy());
  const column = screen.getByRole('heading', { name: 'Pattern' }).closest('section');
  expect(column?.textContent).toContain('drops lead hand');
  expect(column?.textContent).not.toContain('No items.');
  expect(container.textContent).toContain('NODES SHOWN: 1');
  expect(screen.queryByText(/No SHADOW knowledge projection data exists/)).toBeNull();
  expect(screen.queryByText(/Older ones may be missing/)).toBeNull();
});

test('a projection Pattern item stays on screen beside the ladder cards, and both are counted', async () => {
  answer({
    items: [{ type: 'Pattern', title: 'PROJECTED_PATTERN', source_event_name: 'x', entity_type: 'athlete', entity_id: 'ath-9', review_state: 'unknown', created_at: 't' }],
    ladder: { items: [record()], truncated: false },
  });
  const { container } = render(<KnowledgeGraphPage />);

  expect(await screen.findByText('PROJECTED_PATTERN')).toBeTruthy();
  expect(screen.getByRole('article', { name: 'drops lead hand athlete / ath-1' })).toBeTruthy();
  expect(container.textContent).toContain('NODES SHOWN: 2');
});

test('a cut-off read says older records may be missing', async () => {
  answer({ ladder: { items: [record()], truncated: true } });
  render(<KnowledgeGraphPage />);

  expect(await screen.findByText('Only the most recent saved records are shown. Older ones may be missing.')).toBeTruthy();
});

test('with no ladder in the answer (switch off, or not staff) the page shows no state at all', async () => {
  answer({});
  const { container } = render(<KnowledgeGraphPage />);

  await waitFor(() => expect(screen.getAllByText('No items.')).toHaveLength(4));
  expect(screen.queryAllByRole('group')).toEqual([]);
  expect(container.textContent).not.toMatch(/Counted|Level:/);
  expect(container.textContent).toContain('NODES SHOWN: 0');
});

test('two athletes with the same behaviour have different card names', () => {
  const subjects = ladderSubjects([record(), record({ snapshot_id: 's2', athlete_id: 'ath-2' })]);
  render(<>{subjects.map((subject) => <KnowledgeLadderCard key={subject.key} subject={subject} />)}</>);
  expect(screen.getByRole('article', { name: 'drops lead hand athlete / ath-1' })).toBeTruthy();
  expect(screen.getByRole('article', { name: 'drops lead hand athlete / ath-2' })).toBeTruthy();
});

// An event card can print an athlete's record id, so it has to go with the ladder.
const eventCard = {
  type: 'Observation', title: 'EVENT_CARD', source_event_name: 'x', entity_type: 'athlete', entity_id: 'ath-9', review_state: 'unknown', created_at: 't',
};
const staffAnswer = { ok: true, json: async () => ({ ok: true, items: [eventCard], ladder: { items: [record()], truncated: false } }) } as Response;
const plainAnswer = { ok: true, json: async () => ({ ok: true, items: [] }) } as Response;
const refusedAnswer = { ok: false, json: async () => ({}) } as Response;

/** Each projection request waits for the test to answer or fail it, in any order. Abort is ignored on purpose. */
function heldReads() {
  const reads: Array<{ answer: (response: Response) => void; fail: (error: Error) => void }> = [];
  global.fetch = jest.fn((url: unknown) => (
    String(url).includes('/api/pilot/shadow/knowledge-projection')
      ? new Promise<Response>((answer, fail) => { reads.push({ answer, fail }); })
      : Promise.resolve({ ok: true, json: async () => ({ authenticated: false }) } as Response)
  )) as unknown as typeof fetch;
  return reads;
}

const expectCleared = () => {
  for (const text of [COUNTED, 'drops lead hand', 'EVENT_CARD', 'athlete / ath-9']) expect(screen.queryByText(text)).toBeNull();
};

const answerRead = (reads: ReturnType<typeof heldReads>, index: number, response: Response) => act(async () => {
  reads[index].answer(response);
});

const send = (target: Window | Document, type: string, persisted?: boolean) => {
  const event = new Event(type);
  if (persisted !== undefined) Object.defineProperty(event, 'persisted', { value: persisted });
  target.dispatchEvent(event);
};

const setVisibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  send(document, 'visibilitychange');
};

const blurAndFocus = () => {
  send(window, 'blur');
  send(window, 'focus');
};

afterEach(() => {
  delete (document as unknown as { visibilityState?: string }).visibilityState;
  act(() => clearRoleSession());
  resetSessionChangedForTests();
  jest.restoreAllMocks();
  window.localStorage.clear();
});

const boundaries: ReadonlyArray<readonly [string, () => void]> = [
  ['sign-out', () => clearRoleSession()],
  ['another sign-in', () => { createPersistentRoleSession('athlete'); }],
  ['restore from the back-forward cache', () => {
    send(window, 'pagehide', true);
    send(window, 'pageshow', true);
  }],
  ['back to the window', blurAndFocus],
  ['tab hidden and seen again', () => {
    setVisibility('hidden');
    setVisibility('visible');
  }],
];

test.each(boundaries)('%s: the ladder leaves the screen at once and access is asked again', async (_name, cross) => {
  for (const next of [plainAnswer, refusedAnswer]) {
    act(() => { createPersistentRoleSession('coach'); });
    const reads = heldReads();
    const { unmount } = render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    expect(screen.getByText(COUNTED)).toBeTruthy();

    act(cross);
    expectCleared();
    expect(reads).toHaveLength(2);

    await answerRead(reads, 1, next);
    expectCleared();
    unmount();
    act(() => clearRoleSession());
  }
});

test.each([
  ['the page is put away', () => send(window, 'pagehide', true)],
  ['the tab is hidden', () => setVisibility('hidden')],
])('%s: nothing is left to paint, nothing is asked, and a late answer is not shown', async (_name, leave) => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  act(leave);
  expectCleared();
  expect(screen.getByText('Loading knowledge projection...')).toBeTruthy();
  expect(reads).toHaveLength(1);

  setVisibility('visible');
  act(blurAndFocus);
  act(leave);
  await answerRead(reads, 1, staffAnswer);
  expectCleared();
});

test('a session change while the tab is hidden asks nothing until the tab is seen', async () => {
  act(() => { createPersistentRoleSession('coach'); });
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  act(() => setVisibility('hidden'));
  act(() => clearRoleSession());
  expect(reads).toHaveLength(1);
  act(() => setVisibility('visible'));
  expect(reads).toHaveLength(2);
});

test('the visibility, focus and restore events of one return make one read', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  act(() => {
    send(window, 'blur');
    send(window, 'pagehide', true);
    setVisibility('hidden');
  });
  act(() => {
    setVisibility('visible');
    send(window, 'pageshow', true);
    send(window, 'focus');
  });
  expect(reads).toHaveLength(2);
  await answerRead(reads, 1, staffAnswer);
  act(() => { send(window, 'focus'); });
  expect(reads).toHaveLength(2);
  expect(screen.getByText(COUNTED)).toBeTruthy();
});

test('the session saved right after mount does not read again; a later change does', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  act(() => { createPersistentRoleSession('coach'); });
  expect(reads).toHaveLength(1);
  act(() => { createPersistentRoleSession('athlete'); });
  expect(reads).toHaveLength(2);
});

test('an answer to an outdated request is dropped, whether it arrives before or after the newer one', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const reads = heldReads();
    const { unmount } = render(<KnowledgeGraphPage />);
    act(blurAndFocus);
    for (const index of order) await answerRead(reads, index, index === 0 ? staffAnswer : plainAnswer);
    expectCleared();
    expect(screen.getAllByText('No items.')).toHaveLength(4);
    unmount();
  }
});

test('an outdated request that fails does not put an error over the newer answer', async () => {
  for (const failOld of [
    (reads: ReturnType<typeof heldReads>) => reads[0].fail(new Error('aborted')),
    (reads: ReturnType<typeof heldReads>) => reads[0].answer(refusedAnswer),
  ]) {
    const reads = heldReads();
    const { unmount } = render(<KnowledgeGraphPage />);
    act(blurAndFocus);
    await answerRead(reads, 1, staffAnswer);
    await act(async () => { failOld(reads); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Projection Unavailable')).toBeNull();
    expect(screen.getByText(COUNTED)).toBeTruthy();
    unmount();
  }
});

test('a page shown for the first time (not restored) does not ask twice', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  act(() => {
    send(window, 'pageshow', false);
    send(window, 'focus');
  });
  expect(reads).toHaveLength(1);
  await answerRead(reads, 0, staffAnswer);
});

/* The clear has to be on the page when the handler returns: a page put away may be frozen before a later render. So
   these events are sent outside act(), which would run that later render for the page. */
test.each([
  ['put away', () => send(window, 'pagehide', true)],
  ['hidden', () => setVisibility('hidden')],
])('a page %s is already cleared when the event handler returns', async (_name, leave) => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  leave();
  expectCleared();
});

/** Runs with window.BroadcastChannel replaced; jsdom has none. */
async function withChannel(replacement: unknown, run: () => Promise<void>) {
  const owner = window as unknown as { BroadcastChannel?: unknown };
  const real = owner.BroadcastChannel;
  owner.BroadcastChannel = replacement;
  try {
    await run();
  } finally {
    resetSessionChangedForTests();
    owner.BroadcastChannel = real;
  }
}

// Two windows: this one shows the ladder and stays visible, with no focus, blur or visibility event; the other is a
// second copy of the notice module, reached only through BroadcastChannel.
test('another window signing out or in clears the ladder at once, and the server is asked only when that has ended', async () => {
  let channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() { channels.push(this); }
    postMessage(data: unknown) { channels.filter((other) => other !== this).forEach((other) => other.onmessage?.({ data })); }
    close() { channels = channels.filter((other) => other !== this); }
  }
  await withChannel(FakeChannel, async () => {
    const reads = heldReads();
    render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    let other!: typeof import('@/src/lib/sessionChanged');
    jest.isolateModules(() => { other = jest.requireActual('@/src/lib/sessionChanged'); });

    let finish!: () => void;
    let change!: Promise<void>;
    act(() => { change = other.changingSession(new Promise<void>((resolve) => { finish = resolve; })); });
    expectCleared();
    expect(reads).toHaveLength(1);

    await act(async () => {
      finish();
      await change;
    });
    expect(reads).toHaveLength(2);
    await answerRead(reads, 1, refusedAnswer);
    expectCleared();
    other.resetSessionChangedForTests();
  });
});

const stored = (key: string, newValue: string | null) => act(() => {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
});

test('notices heard through storage: a read already out is dropped, and coming back asks though no end was heard', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  stored('ppbf.sessionChangedAt', 'start:one other-tab:1');
  await answerRead(reads, 0, staffAnswer);
  expectCleared();
  expect(reads).toHaveLength(1);

  act(() => { send(window, 'focus'); });
  expect(reads).toHaveLength(2);
  await answerRead(reads, 1, staffAnswer);
  expect(screen.getByText(COUNTED)).toBeTruthy();
});

test('another window recording a sign-out on this device clears the ladder and asks again; other storage does not', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  stored('something.else', '1');
  stored('ppbf.device.gymTabletSignedOutAt', null);
  expect(screen.getByText(COUNTED)).toBeTruthy();
  stored('ppbf.device.gymTabletSignedOutAt', '1000');
  expectCleared();
  expect(reads).toHaveLength(2);
});

test('after the page is gone a notice asks nothing', async () => {
  const reads = heldReads();
  const { unmount } = render(<KnowledgeGraphPage />);
  unmount();
  stored('ppbf.sessionChangedAt', 'changed other-tab:1');
  stored('ppbf.device.gymTabletSignedOutAt', '1000');
  expect(reads).toHaveLength(1);
});

test('a window that can hear no other window shows the ladder only while it has focus', async () => {
  await withChannel(class { constructor() { throw new Error('blocked'); } }, async () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const focused = jest.spyOn(document, 'hasFocus').mockReturnValue(false);
    const reads = heldReads();
    render(<KnowledgeGraphPage />);
    expect(reads).toHaveLength(0);

    focused.mockReturnValue(true);
    act(() => { send(window, 'focus'); });
    await answerRead(reads, 0, staffAnswer);
    expect(screen.getByText(COUNTED)).toBeTruthy();

    focused.mockReturnValue(false);
    act(() => { send(window, 'blur'); });
    expectCleared();
    expect(reads).toHaveLength(1);
  });
});

test('a window that can hear the others keeps the ladder while it is not focused', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  act(() => { send(window, 'blur'); });
  expect(screen.getByText(COUNTED)).toBeTruthy();
});

// Chromium's order for a restore: visible, then pageshow, and no focus event.
test('restored while a sign-in begun elsewhere never ended: the server is asked, not waited for, and asked again later', async () => {
  jest.useFakeTimers();
  try {
    const reads = heldReads();
    render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    act(() => {
      send(window, 'pagehide', true);
      setVisibility('hidden');
    });
    window.localStorage.setItem('ppbf.sessionChangedAt', 'start:microsoft other-tab:1');
    act(() => { setVisibility('visible'); });
    act(() => { send(window, 'pageshow', true); });
    await answerRead(reads, reads.length - 1, staffAnswer);
    expect(screen.getByText(COUNTED)).toBeTruthy();
    const before = reads.length;
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    expect(reads).toHaveLength(before + 1);
    await answerRead(reads, before, staffAnswer);
    stored('ppbf.sessionChangedAt', 'end:microsoft other-tab:2');
    expectCleared();
  } finally {
    jest.useRealTimers();
  }
});

test.each([
  ['refuses', (reads: ReturnType<typeof heldReads>) => reads[1].answer(refusedAnswer)],
  ['does not answer', (reads: ReturnType<typeof heldReads>) => reads[1].fail(new Error('offline'))],
])('left in view, the page asks again every five minutes, and clears when the server %s', async (_name, end) => {
  jest.useFakeTimers();
  try {
    const reads = heldReads();
    const { unmount } = render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000 - 1); });
    expect(reads).toHaveLength(1);
    act(() => { jest.advanceTimersByTime(1); });
    expect(reads).toHaveLength(2);
    // Nobody is known to have changed, so what is being read is not blanked while the server is asked.
    expect(screen.getByText(COUNTED)).toBeTruthy();

    await act(async () => { end(reads); });
    expectCleared();
    expect(screen.getByRole('alert')).toBeTruthy();

    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    await answerRead(reads, 2, staffAnswer);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(COUNTED)).toBeTruthy();
    unmount();
    jest.advanceTimersByTime(5 * 60 * 1000);
    expect(reads).toHaveLength(3);
  } finally {
    jest.useRealTimers();
  }
});

test('a refresh due while the page is hidden or a session change is running asks nothing', async () => {
  jest.useFakeTimers();
  try {
    const reads = heldReads();
    render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    act(() => setVisibility('hidden'));
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    expect(reads).toHaveLength(1);
    act(() => setVisibility('visible'));
    expect(reads).toHaveLength(2);
    stored('ppbf.sessionChangedAt', 'start:one other-tab:1');
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    expect(reads).toHaveLength(2);
  } finally {
    jest.useRealTimers();
  }
});

test('the badge matches the words: a tick only for a counted record', () => {
  for (const [counted, glyph, className] of [[true, '✓', 'badge badge--cleared'], [false, '◌', 'badge badge--filed']] as const) {
    const { unmount } = card(record({ counted, reasons: counted ? [] : ['SUPERSEDED'] }));
    const badge = screen.getByText(counted ? 'Pattern: Counted' : 'Pattern: Not counted');
    expect([badge.querySelector('i')?.textContent, badge.className]).toEqual([glyph, className]);
    unmount();
  }
});

test('of two lesson records for one behaviour, the newest is the one shown', () => {
  const lesson = (snapshot_id: string) => record({ snapshot_id, policy_kind: 'athlete_lesson', tier: null, counted: false, reasons: ['LESSON_BAR_HELD'] });
  expect(ladderSubjects([lesson('newer'), lesson('older')])[0].lesson?.snapshot_id).toBe('newer');
});

test('a failed read leaves the screen when the page asks again', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, refusedAnswer);
  expect(screen.getByRole('alert')).toBeTruthy();
  act(blurAndFocus);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Loading knowledge projection...')).toBeTruthy();
});

test('a sign-out before this tab had saved any session still clears the page', async () => {
  const reads = heldReads();
  render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  act(() => clearRoleSession());
  expectCleared();
  expect(reads).toHaveLength(2);
});

test('a refresh that is never answered: the next one clears the page before it asks', async () => {
  jest.useFakeTimers();
  try {
    const reads = heldReads();
    render(<KnowledgeGraphPage />);
    await answerRead(reads, 0, staffAnswer);
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    expect(screen.getByText(COUNTED)).toBeTruthy();
    act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
    expectCleared();
    expect(reads).toHaveLength(3);
    await answerRead(reads, 1, staffAnswer);
    expectCleared();
  } finally {
    jest.useRealTimers();
  }
});

/* A notice clears the page before its handler returns. Sent outside act(), which would otherwise run the later render
   an ordinary update leaves behind. */
test.each([
  ['the shared notice', () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue: 'start:one other-tab:1' }));
  }],
  ["the tablet's sign-out mark", () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.device.gymTabletSignedOutAt', newValue: '1000' }));
  }],
  ['the role session of this tab', () => clearRoleSession()],
])('%s: no athlete data is left when the notice handler returns', async (_name, notify) => {
  act(() => { createPersistentRoleSession('coach'); });
  const reads = heldReads();
  const { container } = render(<KnowledgeGraphPage />);
  await answerRead(reads, 0, staffAnswer);
  expect(container.textContent).toContain('ath-1');
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  notify();
  expectCleared();
  expect(container.textContent).not.toMatch(/ath-|Counted|Level:/);
  expect(errors.mock.calls.filter(([message]) => String(message).includes('flushSync'))).toEqual([]);
});

// The session bar can find this tab's 8-hour role cache expired while it renders. The notice waits for that render to
// end (roleSession.ts), so the page can clear with flushSync here too.
test('the role cache expiring while another component renders clears the page right after that render, with no flushSync warning', async () => {
  const Bar = () => <p>{useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null)?.role ?? 'nobody'}</p>;
  act(() => { createPersistentRoleSession('coach'); });
  const reads = heldReads();
  const { container, rerender } = render(<><Bar /><KnowledgeGraphPage /></>);
  await answerRead(reads, 0, staffAnswer);
  expect(container.textContent).toContain('ath-1');
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now + ROLE_SESSION_TTL_MS + 1);
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  rerender(<><Bar /><KnowledgeGraphPage /></>);
  await Promise.resolve();
  expect(errors.mock.calls.filter(([message]) => /flushSync|while rendering a different component/.test(String(message)))).toEqual([]);
  expectCleared();
  expect(container.textContent).not.toMatch(/ath-|Counted|Level:/);
  expect(screen.getByText('nobody')).toBeTruthy();
  expect(reads).toHaveLength(2);
});
