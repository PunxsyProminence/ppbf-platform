/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import DecisionLoopReviewPage from './page';
import { handOffArrivalAthlete, POST_TO_FAMILY_SECTION, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { gymDayIso } from '@/src/lib/gymTime';

/* A PROBE ON EVERY COMMIT. WorkAxis sits at the foot of the page and renders
   whenever the page does. This stand-in records, after each commit and before
   anything else can run, which athlete the picker says is selected and all
   the text on screen -- so a test can ask whether there was EVER a commit
   with athlete B selected and athlete A's records up, not just whether the
   last one is clean. An effect that clears the old records after the new
   selection has rendered produces exactly such a commit. */
const committed: Array<{ selected: string; text: string }> = [];
jest.mock('@/components/WorkAxis', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useLayoutEffect } = require('react') as typeof import('react');
  return {
    __esModule: true,
    default: function WorkAxisProbe() {
      useLayoutEffect(() => {
        const picker = Array.from(document.querySelectorAll('label'))
          .find((label) => label.querySelector('.t-label')?.textContent === 'Athlete')
          ?.querySelector('select');
        committed.push({ selected: picker?.value ?? '', text: document.body.textContent ?? '' });
      });
      return null;
    },
  };
});

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

/* Every route this page reads answers success as `{ ok: true, ... }`, and
   the page now requires it. A fixture that does not say otherwise is a
   success body; one that carries its own `ok` (or is not a plain object) is
   sent exactly as written. */
function jsonResponse(body: unknown, ok = true) {
  const sent =
    ok && body && typeof body === 'object' && !Array.isArray(body) && !('ok' in (body as object))
      ? { ok: true, ...(body as object) }
      : body;
  return { ok, json: async () => sent } as Response;
}

/* WHAT EACH WRITE ROUTE ANSWERS ON SUCCESS, read from the routes themselves:
     shadow/recommendations/decide { ok: true, recommendation: <row> }
     shadow/decisions           { ok: true, decision: <row> }
     shadow/near-misses         { ok: true, nearMiss: <row> }
     incidents                  { ok: true, escalation: <row> }
     intake/domain-upsert       { ok: true, entity_type, entity_id, athlete_id }
     shadow/decision-outcomes   { ok: true, outcome: <row> }
   `acknowledge` builds that answer for the request it was sent. A test that
   wants "the server accepted it" releases ACK; the fetch doubles turn ACK into
   the right acknowledgement for the route that was called. */
const ACK = { ok: true, json: async () => ({ ok: true, __genericAck: true }) } as Response;

function acknowledge(url: string, init?: RequestInit): Response {
  const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (url.includes('/recommendations/decide')) {
    return jsonResponse({ ok: true, recommendation: { recommendation_id: sent.recommendationId, athlete_id: sent.athleteId, status: sent.decision } });
  }
  if (url.includes('/shadow/decisions')) {
    return jsonResponse({ ok: true, decision: { decision_id: 'dec-new', athlete_id: sent.athleteId } });
  }
  if (url.includes('/shadow/near-misses')) {
    return jsonResponse({ ok: true, nearMiss: { near_miss_id: 'nm-new', athlete_id: sent.athleteId } });
  }
  if (url.includes('/api/pilot/incidents')) {
    return jsonResponse({ ok: true, escalation: { escalation_id: 'esc-1', athlete_id: sent.athleteId, source_type: 'incident' } });
  }
  if (url.includes('/intake/domain-upsert')) {
    return jsonResponse({ ok: true, entity_type: sent.entity_type, entity_id: 'obs-1', athlete_id: sent.athlete_id });
  }
  if (url.includes('/shadow/decision-outcomes')) {
    return jsonResponse({ ok: true, outcome: { outcome_id: 'out-1', decision_id: sent.decisionId, match_state: sent.matchState } });
  }
  if (url.includes('/parent-tasks')) {
    return jsonResponse({ ok: true, task: { due_date: sent.due_date, completed_at: null } });
  }
  throw new Error(`No acknowledgement known for ${url}`);
}

/* The roster every fixture answers unless it says otherwise. The picker is the
   page's only way to choose an athlete (the free-text ID box is gone), so every
   id a test picks is on it -- including ids that are awkward as object keys,
   which the server can still send. */
const TEST_ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Jordan T.' },
  { athlete_id: 'ath-2', full_name: 'Second Athlete' },
  { athlete_id: 'ath-a', full_name: 'Athlete A' },
  { athlete_id: 'ath-b', full_name: 'Athlete B' },
  { athlete_id: 'ath-c', full_name: 'Athlete C' },
  { athlete_id: 'ath-z ', full_name: 'Athlete Z' },
  { athlete_id: 'constructor', full_name: 'Odd Id One' },
  { athlete_id: 'toString', full_name: 'Odd Id Two' },
  { athlete_id: '__proto__', full_name: 'Odd Id Three' },
  { athlete_id: 'hasOwnProperty', full_name: 'Odd Id Four' },
];

/** The athlete picker. */
function athletePicker(): HTMLSelectElement {
  return screen.getByLabelText('Athlete') as HTMLSelectElement;
}

/** The athlete picker, once the roster has filled it. */
async function rosterLoaded(): Promise<HTMLSelectElement> {
  const picker = await screen.findByLabelText('Athlete') as HTMLSelectElement;
  await waitFor(() => expect(picker.options.length).toBeGreaterThan(1));
  return picker;
}

async function answer(url: string, init: RequestInit | undefined, given: Response | Promise<Response>): Promise<Response> {
  const response = await given;
  return response === ACK ? acknowledge(url, init) : response;
}

function installFetch(overrides: Record<string, unknown> = {}) {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const key = String(url);
    if (key.includes('/api/pilot/athletes/list')) {
      return jsonResponse({ items: TEST_ROSTER });
    }
    if (key.includes('/api/pilot/shadow/medical-status')) {
      // Overridable in the same shape as domainUpsert/incidents below. All
      // four shadow reads are awaited together and read through one
      // readJsonOrThrow chain, so refusing this one is how a test makes the
      // whole load fail -- which is the only state in which the four panels
      // below are unreadable rather than empty.
      const handler = overrides.medicalStatus as ((init?: RequestInit) => Response) | undefined;
      return handler ? handler(init) : jsonResponse({ status: null, effectiveStatus: 'no_record' });
    }
    if (key.includes('/api/pilot/shadow/recommendations')) {
      return jsonResponse({ recommendations: [] });
    }
    if (key.includes('/api/pilot/shadow/decisions')) {
      const handler = overrides.decisions as ((init?: RequestInit) => Response) | undefined;
      return handler ? handler(init) : jsonResponse({ decisions: [] });
    }
    if (key.includes('/api/pilot/shadow/near-misses')) {
      const handler = overrides.nearMisses as ((init?: RequestInit) => Response) | undefined;
      return handler ? handler(init) : jsonResponse({ nearMisses: [] });
    }
    if (key.includes('/api/pilot/intake/domain-upsert')) {
      const handler = overrides.domainUpsert as ((init?: RequestInit) => Response) | undefined;
      return handler ? answer(key, init, handler(init)) : acknowledge(key, init);
    }
    if (key.includes('/api/pilot/incidents')) {
      const handler = overrides.incidents as ((init?: RequestInit) => Response) | undefined;
      return handler ? answer(key, init, handler(init)) : acknowledge(key, init);
    }
    // The family goals panel (PH-06b) reads the selected athlete's goals.
    if (key.includes('/api/pilot/coach/family-goals')) {
      const handler = overrides.familyGoals as ((url: string) => Response) | undefined;
      return handler ? handler(key) : jsonResponse({ items: [] });
    }
    if (key.includes('/api/pilot/parent-tasks')) {
      const handler = overrides.parentTasks as ((init?: RequestInit) => Response) | undefined;
      if (handler) return handler(init);
      const sent = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return jsonResponse({ ok: true, task: { due_date: sent.due_date, completed_at: null } });
    }
    // Message the Athlete's "Sent to this athlete" list (#1542, FC-06); empty here.
    if (key.includes('/api/pilot/coach/athlete-messages')) {
      return jsonResponse({ ok: true, items: [] });
    }
    // Messages a guardian started to the coach, and the unread line (W4 item 4); none here.
    if (key.includes('/api/pilot/coach/family-threads/unread') && overrides.familyThreadsUnread) {
      return (overrides.familyThreadsUnread as () => Response)();
    }
    if (key.includes('/api/pilot/coach/family-thread-reads')) {
      (overrides.familyThreadReads as (() => void) | undefined)?.();
      return jsonResponse({ ok: true, read: JSON.parse(String(init?.body ?? '{}')) });
    }
    if (key.includes('/api/pilot/coach/family-threads?') && overrides.familyThreads) {
      return (overrides.familyThreads as (url: string) => Response)(key);
    }
    if (key.includes('/api/pilot/coach/family-threads')) {
      return jsonResponse({ ok: true, items: [] });
    }
    throw new Error(`Unexpected fetch: ${key}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function selectAthlete() {
  render(<DecisionLoopReviewPage />);
  const input = await rosterLoaded();
  fireEvent.change(input, { target: { value: 'ath-1' } });
  await screen.findByText('Behavior & Habit Note');
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

test('under the Athlete picker, an athlete with unseen family messages is named; a tap chooses them and goes to the family section (W4 item 4)', async () => {
  installFetch({ familyThreadsUnread: () => jsonResponse({ ok: true, items: [{ athlete_id: 'ath-2', unseen: 2 }] }) });
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
  try {
    render(<DecisionLoopReviewPage />);
    const picker = await rosterLoaded();
    const section = picker.closest('section') as HTMLElement;
    const addressBefore = window.location.href;
    fireEvent.click(await within(section).findByRole('button', { name: 'Second Athlete (2 new)' }));
    await waitFor(() => expect(athletePicker().value).toBe('ath-2'));
    await waitFor(() => expect(scrolled.map((element) => element.id)).toContain(POST_TO_FAMILY_SECTION));
    // The page's own selection, never the address: no athlete id in it (Q4.4 A).
    expect(window.location.href).toBe(addressBefore);
    expect(window.location.href).not.toContain('ath-2');
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('a tap on the athlete already on screen only goes to the family section: their records are not read again (W4 item 4)', async () => {
  const fetchMock = installFetch({ familyThreadsUnread: () => jsonResponse({ ok: true, items: [{ athlete_id: 'ath-2', unseen: 2 }] }) });
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
  try {
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-2' } });
    await screen.findByText('Behavior & Habit Note');
    const reads = () => fetchMock.mock.calls.filter((call) => String(call[0]).includes('/medical-status')).length;
    const before = reads();
    fireEvent.click(await within(athletePicker().closest('section') as HTMLElement).findByRole('button', { name: 'Second Athlete (2 new)' }));
    expect(scrolled.map((element) => element.id)).toEqual([POST_TO_FAMILY_SECTION]);
    expect(reads()).toBe(before);
    expect(athletePicker().value).toBe('ath-2');
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('a tap on the athlete on screen while their records are read goes to the family section once they are in (W4 item 4)', async () => {
  let release: () => void = () => {};
  let held = false;
  installFetch({
    familyThreadsUnread: () => jsonResponse({ ok: true, items: [{ athlete_id: 'ath-2', unseen: 2 }] }),
    medicalStatus: () => {
      if (held) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
      held = true;
      return new Promise<Response>((resolve) => { release = () => resolve(jsonResponse({ status: null, effectiveStatus: 'no_record' })); });
    },
  });
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
  try {
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-2' } });
    fireEvent.click(await within(athletePicker().closest('section') as HTMLElement).findByRole('button', { name: 'Second Athlete (2 new)' }));
    expect(scrolled).toEqual([]);
    await act(async () => release());
    await waitFor(() => expect(scrolled.map((element) => element.id)).toEqual([POST_TO_FAMILY_SECTION]));
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test('once the panel records a guardian post as seen, the line under the picker is read again (W4 item 4)', async () => {
  let unseen = 1;
  installFetch({
    familyThreadsUnread: () => jsonResponse({ ok: true, items: unseen ? [{ athlete_id: 'ath-2', unseen }] : [] }),
    // Only the recorded read clears it: the line must be read again because of it.
    familyThreadReads: () => {
      unseen = 0;
    },
    familyThreads: () => {
      return jsonResponse({ ok: true, items: [{
        thread_id: 't1', athlete_id: 'ath-2', created_at: '2026-11-25T03:00:00.000Z', guardian_name: 'A Guardian',
        posts: [{ post_id: 'p1', from: 'guardian', staff_name: null, text: 'Is practice on Saturday?', created_at: '2026-11-25T03:00:00.000Z', new_to_me: true }],
      }] });
    },
  });
  // As a browser does: a watched post that is on screen is reported as soon as it is watched.
  class OnScreenObserver {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 10 }, rootBounds: { height: 800 } } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = OnScreenObserver;
  try {
    render(<DecisionLoopReviewPage />);
    const section = (await rosterLoaded()).closest('section') as HTMLElement;
    fireEvent.click(await within(section).findByRole('button', { name: 'Second Athlete (1 new)' }));
    await screen.findByText('Is practice on Saturday?');
    await waitFor(() => expect(within(section).queryByRole('button', { name: /new\)$/ })).toBeNull());
  } finally {
    delete (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
  }
});

test('RECOG-2 a behavior note retried after a failed reply carries the same note_id; edited words and a confirmed save get a new one', async () => {
  let failNext = true;
  const fetchMock = installFetch({
    domainUpsert: () => {
      if (failNext) {
        failNext = false;
        return { ok: false, status: 500, json: async () => ({ error: 'lost' }) } as unknown as Response;
      }
      return ACK;
    },
  });
  await selectAthlete();
  const ids = () => fetchMock.mock.calls
    .filter((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'))
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)).payload.note_id);

  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Helped set up the mats.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));
  await waitFor(() => expect(ids()).toHaveLength(1));
  await screen.findByRole('button', { name: 'Log Note' });
  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));
  await screen.findByText('Note logged.');
  expect(ids()).toHaveLength(2);
  expect(ids()[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(ids()[1]).toBe(ids()[0]);
});

test('RECOG-2 a lost note to athlete A, a note to B, then a retry for A reuses A\'s note_id', async () => {
  let failNext = true;
  const fetchMock = installFetch({
    domainUpsert: () => {
      if (failNext) {
        failNext = false;
        return { ok: false, status: 500, json: async () => ({ error: 'lost' }) } as unknown as Response;
      }
      return ACK;
    },
  });
  render(<DecisionLoopReviewPage />);
  const input = await rosterLoaded();
  const sent = () => fetchMock.mock.calls
    .filter((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'))
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)) as { athlete_id: string; payload: { note_id?: string } });
  const log = async (athlete: string, words: string, count: number) => {
    fireEvent.change(input, { target: { value: athlete } });
    await screen.findByText('Behavior & Habit Note');
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: words } });
    fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));
    await waitFor(() => expect(sent()).toHaveLength(count));
    await screen.findByRole('button', { name: 'Log Note' });
  };
  await log('ath-1', 'Helped set up the mats.', 1);
  await log('ath-2', 'Cleaned up after practice.', 2);
  await log('ath-1', 'Helped set up the mats.', 3);
  const posts = sent();
  expect(posts.map((p) => p.athlete_id)).toEqual(['ath-1', 'ath-2', 'ath-1']);
  expect(posts[2].payload.note_id).toBe(posts[0].payload.note_id);
  expect(posts[1].payload.note_id).not.toBe(posts[0].payload.note_id);
});

test('logging a behavior note posts entity_type coach_note with a generic note_type, no invented taxonomy', async () => {
  const fetchMock = installFetch();
  await selectAthlete();

  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Showed real effort helping a younger athlete warm up.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));

  await waitFor(() => {
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'));
    expect(call).toBeDefined();
  });

  const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'));
  const body = JSON.parse(String((call?.[1] as RequestInit).body));
  expect(body).toEqual({
    entity_type: 'coach_note',
    athlete_id: 'ath-1',
    payload: {
      note_type: 'behavior_standard',
      note_text: 'Showed real effort helping a younger athlete warm up.',
      note_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
    },
  });

  await screen.findByText('Note logged.');
});

test('the textarea clears after a successful log', async () => {
  installFetch();
  await selectAthlete();

  const textarea = screen.getByLabelText('Note') as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: 'A note.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));

  await waitFor(() => expect(textarea.value).toBe(''));
});

test('an empty note does not submit', async () => {
  const fetchMock = installFetch();
  await selectAthlete();

  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));

  expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'))).toBe(false);
});

// UXB-38: a 200 that does not carry the roster is not an empty roster, and an
// empty roster is said.
test('a roster answer without the list is a failed read with Check again, not an empty picker', async () => {
  global.fetch = jest.fn(async () => jsonResponse({ ok: true })) as unknown as typeof fetch;
  render(<DecisionLoopReviewPage />);
  expect(await screen.findByText("Couldn't load your athletes.")).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  expect(screen.queryByText('No athletes on your roster.')).toBeNull();
});

test('an empty roster says so', async () => {
  global.fetch = jest.fn(async () => jsonResponse({ items: [] })) as unknown as typeof fetch;
  render(<DecisionLoopReviewPage />);
  expect(await screen.findByText('No athletes on your roster.')).toBeInTheDocument();
});

test('a failed log shows the error, not a false success message', async () => {
  installFetch({ domainUpsert: () => jsonResponse({ error: 'Forbidden' }, false) });
  await selectAthlete();

  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'A note.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));

  await screen.findByText('Forbidden');
  expect(screen.queryByText('Note logged.')).toBeNull();
});

// FC-06: the message box belongs to the athlete it was opened for. Fails if
// <MessageAthlete> loses key={athleteId} and a draft for one athlete carries
// over to the next.
test('a message typed for one athlete is not left in the box after switching to another', async () => {
  installFetch();
  render(<DecisionLoopReviewPage />);
  const picker = await rosterLoaded();

  fireEvent.change(picker, { target: { value: 'ath-a' } });
  const boxA = await screen.findByLabelText('Message to the athlete');
  fireEvent.change(boxA, { target: { value: 'For Athlete A only.' } });
  expect(boxA).toHaveValue('For Athlete A only.');

  fireEvent.change(picker, { target: { value: 'ath-b' } });
  await waitFor(() => expect(athletePicker().value).toBe('ath-b'));
  expect(await screen.findByLabelText('Message to the athlete')).toHaveValue('');
});

// Capability #90, scoped to one-directional send: a coach message to the
// athlete's family, reusing domain-upsert exactly like the Behavior Note
// panel, with note_type: 'parent_message' -- the one value
// listParentMessages reads back on the guardian's Messages tab.
describe('Message Home (#90)', () => {
  test('posts entity_type coach_note with note_type parent_message', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Great effort at practice this week!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'));
      expect(call).toBeDefined();
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'));
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body).toEqual({
      entity_type: 'coach_note',
      athlete_id: 'ath-1',
      payload: { note_type: 'parent_message', note_text: 'Great effort at practice this week!' },
    });

    await screen.findByText("Posted to the family's page.");
  });

  test("a successful post re-reads what is on the family's page, for that athlete (#1542)", async () => {
    const fetchMock = installFetch();
    await selectAthlete();
    const reads = () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/pilot/coach/family-notes?athlete_id=ath-1'));
    await waitFor(() => expect(reads().length).toBeGreaterThan(0));
    const before = reads().length;

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Great effort at practice this week!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    await screen.findByText("Posted to the family's page.");

    await waitFor(() => expect(reads().length).toBe(before + 1));
  });

  test('the textarea clears after a successful send', async () => {
    installFetch();
    await selectAthlete();

    const textarea = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'A message.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await waitFor(() => expect(textarea.value).toBe(''));
  });

  test('an empty message does not submit', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'))).toBe(false);
  });

  test('a failed send shows the error, not a false success message', async () => {
    installFetch({ domainUpsert: () => jsonResponse({ error: 'Forbidden' }, false) });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'A message.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText('Forbidden');
    expect(screen.queryByText("Posted to the family's page.")).toBeNull();
  });

  // Lane P6 (OD-2026-10-08-006/-007): a due date makes the message a task the
  // family ticks off. It is a SECOND write to /api/pilot/parent-tasks, made
  // only after the note is acknowledged and carrying that note's id.
  test('a due date posts the note first, then the task with the acknowledged note id', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Medical form is due.' } });
    fireEvent.change(screen.getByLabelText('Due by (optional)'), { target: { value: '2026-10-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page, due October 20, 2026.");

    const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/domain-upsert') || u.includes('/parent-tasks'));
    expect(urls.map((u) => u.replace(/^.*\/api\/pilot/, ''))).toEqual(['/intake/domain-upsert', '/parent-tasks']);
    const task = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/parent-tasks'));
    expect(JSON.parse(String((task?.[1] as RequestInit).body))).toEqual({
      note_id: 'obs-1',
      athlete_id: 'ath-1',
      due_date: '2026-10-20',
    });
    expect((task?.[1] as RequestInit).credentials).toBe('include');
    expect((screen.getByLabelText('Due by (optional)') as HTMLInputElement).value).toBe('');
  });

  test('no due date: no task write at all', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Great week.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page.");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/parent-tasks'))).toBe(false);
  });

  test('the task write failing says the message posted without its due date, not that the post failed', async () => {
    installFetch({ parentTasks: () => jsonResponse({ error: 'Forbidden: role may not set a parent task' }, false) });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Medical form is due.' } });
    fireEvent.change(screen.getByLabelText('Due by (optional)'), { target: { value: '2026-10-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page, but without the due date -- Forbidden: role may not set a parent task");
    expect(screen.queryByText(/^Failed to /)).toBeNull();
    // The note is on the family's page; the boxes must not hold it for a second post.
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Due by (optional)') as HTMLInputElement).value).toBe('');
  });

  test.each([
    ['a 200 without the task envelope', () => jsonResponse({ ok: true })],
    ['a dropped connection', () => { throw new Error('Failed to fetch'); }],
  ])('%s on the task write is "not confirmed", never "did not save"', async (_name, parentTasks) => {
    installFetch({ parentTasks });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Medical form is due.' } });
    fireEvent.change(screen.getByLabelText('Due by (optional)'), { target: { value: '2026-10-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page, but the due date was not confirmed -- it may or may not have saved.");
    expect(screen.queryByText(/without the due date/)).toBeNull();
    expect(screen.queryByText(/^Failed to /)).toBeNull();
  });

  test('a task acknowledgement for a different date is not this write’s', async () => {
    installFetch({ parentTasks: () => jsonResponse({ ok: true, task: { due_date: '2026-10-21', completed_at: null } }) });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Medical form is due.' } });
    fireEvent.change(screen.getByLabelText('Due by (optional)'), { target: { value: '2026-10-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText(/but the due date was not confirmed/);
  });
});

describe('Family goals (PH-06b)', () => {
  const goal = (athleteId: string, title: string) => ({
    goal_id: `g-${athleteId}`, title, support_action: 'At home.', target_date: null,
    state: 'active', completed_at: null, set_by: 'A guardian', mine_to_change: false,
  });
  const familyGoals = (url: string) =>
    url.includes('athlete_id=ath-1')
      ? jsonResponse({ items: [goal('ath-1', 'Lights out by nine')] })
      : jsonResponse({ items: [goal('ath-2', 'Wrap hands at home')] });

  test("the panel reads and shows the selected athlete's family goals, and only theirs after a switch", async () => {
    const fetchMock = installFetch({ familyGoals });
    await selectAthlete();

    expect(await screen.findByText('Lights out by nine')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Family goals' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/coach/family-goals?athlete_id=ath-1'))).toBe(true);

    // A draft typed for one athlete is not left in the box for the next (key).
    const addForm = () => screen.getByRole('form', { name: 'Add a goal for the family' });
    fireEvent.change(within(addForm()).getByLabelText('Goal'), { target: { value: 'For ath-1 only' } });

    fireEvent.change(athletePicker(), { target: { value: 'ath-2' } });
    expect(await screen.findByText('Wrap hands at home')).toBeInTheDocument();
    expect(screen.queryByText('Lights out by nine')).toBeNull();
    expect(within(addForm()).getByLabelText('Goal')).toHaveValue('');
  });
});

// Round 9 review: capability #152's Report Incident form shipped with zero
// test coverage -- only the server route and the pure function were
// exercised, never the UI a coach actually uses to file one.
describe('Report Incident (#152)', () => {
  test('severity defaults to high and posts the payload the route expects', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Athlete was struck after the bell.' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/incidents'));
      expect(call).toBeDefined();
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/incidents'));
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body).toEqual({
      athleteId: 'ath-1',
      description: 'Athlete was struck after the bell.',
      severity: 'high',
      occurredAt: undefined,
    });

    await screen.findByText('Incident filed -- it is now in the escalation queue.');
  });

  test('an explicit critical severity and an occurredAt value both pass through', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    const incidentSection = screen.getByText('Report Incident').closest('section') as HTMLElement;
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Ambulance called.' } });
    fireEvent.change(within(incidentSection).getByLabelText('Severity'), { target: { value: 'critical' } });
    fireEvent.change(screen.getByLabelText('When it happened (optional, if not today)'), { target: { value: '2026-08-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/incidents'));
      expect(call).toBeDefined();
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/incidents'));
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body).toEqual({
      athleteId: 'ath-1',
      description: 'Ambulance called.',
      severity: 'critical',
      occurredAt: '2026-08-05',
    });
  });

  test('the description clears after a successful file', async () => {
    installFetch();
    await selectAthlete();

    const textarea = screen.getByLabelText('What happened') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Something happened.' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    await waitFor(() => expect(textarea.value).toBe(''));
  });

  test('an empty description does not submit', async () => {
    const fetchMock = installFetch();
    await selectAthlete();

    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/incidents'))).toBe(false);
  });

  test('a failed file shows the error, not a false success message', async () => {
    installFetch({ incidents: () => jsonResponse({ error: 'Forbidden' }, false) });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Something happened.' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    await screen.findByText('Forbidden');
    expect(screen.queryByText('Incident filed -- it is now in the escalation queue.')).toBeNull();
  });

  test('the submit button disables while the request is in flight, so a double click cannot file twice', async () => {
    let resolveIncident: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      resolveIncident = resolve;
    });
    const fetchMock = installFetch({
      incidents: async () => {
        await pending;
        return ACK;
      },
    });
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Something happened.' } });
    const button = screen.getByRole('button', { name: 'File Incident Report' });
    fireEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);

    resolveIncident?.();
    await waitFor(() => expect(button).not.toBeDisabled());

    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/api/pilot/incidents'))).toHaveLength(1);
  });
});

// Round 9 review: incidentFiledMessage/behaviorNoteMessage were never
// cleared on an athlete switch, so a stale "Incident filed" confirmation
// from athlete A kept showing under athlete B's panel.
test('switching athletes clears a stale incident-filed confirmation', async () => {
  installFetch();
  await selectAthlete();

  fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Something happened.' } });
  fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
  await screen.findByText('Incident filed -- it is now in the escalation queue.');

  fireEvent.change(athletePicker(), { target: { value: 'ath-2' } });

  await waitFor(() => expect(screen.queryByText('Incident filed -- it is now in the escalation queue.')).toBeNull());
});

// ONE LOAD FEEDS FOUR PANELS, SO ONE FAILURE SILENCES FOUR PANELS.
//
// refreshAll reads medical status, recommendations, decisions and near-misses
// together. When it throws, none of the four setters run, so all four keep
// their initial empties -- and every one of those empties is a sentence
// asserting a fact. The worst of them is "No medical administrative status
// recorded yet", which is what a coach reads immediately before putting a
// child into contact work; on a failed read the honest word is UNKNOWN, and
// the error line in the picker header is not enough while four panels
// underneath it independently say "clear".
describe('a decision loop nobody could read never reads as a clear one', () => {
  test('a failed load says all four panels are unreadable, and none of them asserts an all-clear', async () => {
    installFetch({ medicalStatus: () => jsonResponse({ error: 'Forbidden' }, false) });
    await selectAthlete();

    // The one that decides whether a child trains today. UNKNOWN, in the
    // page's own words, and explicitly not "no restriction on record".
    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expect(screen.getByText(/UNKNOWN/)).toBeTruthy();
    expect(screen.queryByText('No medical administrative status recorded yet.')).toBeNull();

    // And the other three, each of which a coach reads as "nothing here".
    expect(screen.getByText(/Recommendations could not be read/i)).toBeTruthy();
    expect(screen.queryByText('No recommendations yet.')).toBeNull();

    expect(screen.getByText(/Decisions could not be read/i)).toBeTruthy();
    expect(screen.queryByText('No decisions recorded yet.')).toBeNull();

    expect(screen.getByText(/Near-misses could not be read/i)).toBeTruthy();
    expect(screen.queryByText('No near-misses flagged yet.')).toBeNull();
  });

  test('an athlete with a genuinely clean record still reads as clean, with no claim of failure', async () => {
    // The other direction, and it carries real weight here: a page that says
    // "could not be read" over four panels every time a coach opens an athlete
    // with nothing on file would make the honest banner worthless within a
    // week.
    installFetch();
    await selectAthlete();

    expect(await screen.findByText('No medical administrative status recorded yet.')).toBeTruthy();
    expect(screen.getByText('No recommendations yet.')).toBeTruthy();
    expect(screen.getByText('No decisions recorded yet.')).toBeTruthy();
    expect(screen.getByText('No near-misses flagged yet.')).toBeTruthy();

    expect(screen.queryByText(/medical administrative status could not be read/i)).toBeNull();
    expect(screen.queryByText(/Recommendations could not be read/i)).toBeNull();
    expect(screen.queryByText(/Decisions could not be read/i)).toBeNull();
    expect(screen.queryByText(/Near-misses could not be read/i)).toBeNull();
  });
});

// THE PREVIOUS CHILD'S RECORDS DO NOT STAY ON SCREEN UNDER THE NEXT ONE.
//
// The four data sets were only ever replaced by a SUCCESSFUL read. A failed
// switch from athlete A to athlete B therefore left A's medical administrative
// status rendered under B, and the render tests `medicalStatus` before it
// tests the failure -- so the "could not be read" line the describe above pins
// never appeared. This is the screen a coach reads before contact work.
describe('switching athletes never leaves the previous athlete on screen', () => {
  const A_STATUS = {
    status_id: 'st-a',
    athlete_id: 'ath-a',
    status: 'cleared',
    restriction_flags: {},
    source_reference: 'ref-for-athlete-a',
    set_by_account_id: 'acct-1',
    set_by_role: 'organization_admin',
    effective_at: '2026-08-01T10:00:00.000Z',
    created_at: '2026-08-01T10:00:00.000Z',
  };
  const A_RECOMMENDATION = {
    recommendation_id: 'rec-a',
    athlete_id: 'ath-a',
    recommendation_text: 'Athlete A: return to light sparring.',
    expected_outcome: 'No symptoms after two rounds.',
    status: 'provisional',
    created_by_account_id: 'acct-1',
    created_at: '2026-08-01T10:00:00.000Z',
    expires_at: '2026-09-01T10:00:00.000Z',
    decided_by_account_id: null,
    decided_at: null,
  };
  const A_DECISION = {
    decision_id: 'dec-a',
    athlete_id: 'ath-a',
    recommendation_id: null,
    decision_text: 'Athlete A: cleared for pad work.',
    expected_outcome: 'Holds form for three rounds.',
    decided_by_account_id: 'acct-1',
    decided_by_role: 'coach',
    status: 'active',
    decided_at: '2026-08-02T10:00:00.000Z',
  };
  const A_NEAR_MISS = {
    near_miss_id: 'nm-a',
    athlete_id: 'ath-a',
    decision_id: null,
    description: 'Athlete A: slipped on the apron.',
    severity: 'low',
    detected_by: 'human',
    created_at: '2026-08-03T10:00:00.000Z',
  };

  type Responder = () => Response | Promise<Response>;

  const PREVIOUS_FAILED = /Something you submitted for the athlete you were on before did not go through/;

  /**
   * A fetch double keyed by athlete. Athlete A always has a full record;
   * what athlete B's four reads do is the test's to decide. `posts` lets a
   * test hold a write open or inspect its body.
   */
  function installSwitchFetch(options: {
    readB?: Responder;
    readA?: Responder;
    post?: (url: string, init: RequestInit) => Response | Promise<Response>;
  } = {}) {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') {
        return options.post ? answer(key, init, options.post(key, init)) : acknowledge(key, init);
      }
      if (key.includes('/api/pilot/athletes/list')) {
        return jsonResponse({
          items: [
            { athlete_id: 'ath-a', full_name: 'Athlete A' },
            { athlete_id: 'ath-b', full_name: 'Athlete B' },
            { athlete_id: 'ath-c', full_name: 'Athlete C' },
            { athlete_id: 'ath-ab', full_name: 'Athlete AB' },
          ],
        });
      }
      // Messages a guardian started to the coach, and the unread line under the picker (W4 item 4).
      if (key.includes('/api/pilot/coach/family-threads')) return jsonResponse({ ok: true, items: [] });
      if (key.includes('athleteId=ath-b')) {
        if (options.readB) return options.readB();
        if (key.includes('/medical-status')) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
        if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
        if (key.includes('/decisions')) return jsonResponse({ decisions: [] });
        return jsonResponse({ nearMisses: [] });
      }
      if (key.includes('athleteId=ath-a')) {
        if (options.readA) await options.readA();
        if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
        if (key.includes('/recommendations')) return jsonResponse({ recommendations: [A_RECOMMENDATION] });
        if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
        return jsonResponse({ nearMisses: [A_NEAR_MISS] });
      }
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function medicalSection(): HTMLElement {
    return screen.getByRole('heading', { name: 'Medical Administrative Status' }).closest('section') as HTMLElement;
  }

  async function openAthleteA() {
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    expect(within(medicalSection()).getByText('cleared')).toBeTruthy();
    expect(screen.getAllByText(A_RECOMMENDATION.recommendation_text).length).toBeGreaterThan(0);
  }

  function switchToB() {
    fireEvent.change(athletePicker(), { target: { value: 'ath-b' } });
  }

  function expectNothingOfAthleteA() {
    expect(within(medicalSection()).queryByText('cleared')).toBeNull();
    expect(screen.queryByText(/ref-for-athlete-a/)).toBeNull();
    expect(screen.queryByText(/Athlete A: return to light sparring/)).toBeNull();
    expect(screen.queryByText(/Athlete A: cleared for pad work/)).toBeNull();
    expect(screen.queryByText(/Athlete A: slipped on the apron/)).toBeNull();
  }

  test('a switch the server refuses shows UNKNOWN for the new athlete, and nothing of the previous one', async () => {
    installSwitchFetch({ readB: () => jsonResponse({ error: 'Service unavailable' }, false) });
    await openAthleteA();

    switchToB();

    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expectNothingOfAthleteA();
    expect(screen.getByText(/Recommendations could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Decisions could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Near-misses could not be read/i)).toBeTruthy();
    // And not the all-clear either.
    expect(screen.queryByText('No medical administrative status recorded yet.')).toBeNull();
  });

  test('a switch whose read throws is treated the same as one the server refused', async () => {
    installSwitchFetch({ readB: () => Promise.reject(new Error('Network request failed')) });
    await openAthleteA();

    switchToB();

    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expectNothingOfAthleteA();
    expect(screen.queryByText('No medical administrative status recorded yet.')).toBeNull();
  });

  test('while the new athlete is still being read, the previous one is already gone and nothing is claimed', async () => {
    installSwitchFetch({ readB: () => new Promise<Response>(() => {}) });
    await openAthleteA();

    switchToB();

    expect(await within(medicalSection()).findByText(/Reading medical administrative status/)).toBeTruthy();
    expectNothingOfAthleteA();
    // Not read yet is not "none on record" and not "could not be read".
    expect(screen.queryByText('No medical administrative status recorded yet.')).toBeNull();
    expect(screen.queryByText('No recommendations yet.')).toBeNull();
    expect(screen.queryByText('No decisions recorded yet.')).toBeNull();
    expect(screen.queryByText('No near-misses flagged yet.')).toBeNull();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  test('a slow read for the previous athlete cannot land after the switch', async () => {
    // The ID box fires a read per keystroke, and reads come back in whatever
    // order the network likes.
    let releaseA: (() => void) | undefined;
    const heldA = new Promise<Response>((resolve) => {
      releaseA = () => resolve(jsonResponse({}));
    });
    installSwitchFetch({ readA: () => heldA });

    render(<DecisionLoopReviewPage />);
    const input = await rosterLoaded();
    fireEvent.change(input, { target: { value: 'ath-a' } });
    fireEvent.change(input, { target: { value: 'ath-b' } });

    expect(await screen.findByText('No medical administrative status recorded yet.')).toBeTruthy();

    releaseA?.();
    // Give the held read every chance to paint.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expectNothingOfAthleteA();
    expect(screen.getByText('No medical administrative status recorded yet.')).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  test('a write for the previous athlete that finishes late does not re-read them onto the new athlete', async () => {
    let releasePost: (() => void) | undefined;
    const heldPost = new Promise<Response>((resolve) => {
      releasePost = () => resolve(ACK);
    });
    installSwitchFetch({ post: () => heldPost });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Athlete A: glove came loose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    switchToB();
    expect(await screen.findByText('No medical administrative status recorded yet.')).toBeTruthy();

    releasePost?.();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expectNothingOfAthleteA();
    expect(screen.getByText('No medical administrative status recorded yet.')).toBeTruthy();
  });

  test('a recommendation selected for the previous athlete is not linked to a decision for the new one', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Link to recommendation (optional)'), { target: { value: 'rec-a' } });
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'Athlete B: bag work only.' } });
    const decisionSection = screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;
    fireEvent.change(within(decisionSection).getByLabelText('Expected outcome'), { target: { value: 'No contact.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true);
    });
    const call = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    expect(String(call?.[0])).toContain('/api/pilot/shadow/decisions');
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body.athleteId).toBe('ath-b');
    expect(body.recommendationId).toBeUndefined();
  });

  test('a re-read that fails after a write does not keep showing the status from before the write', async () => {
    // The write (a near-miss) succeeds, the re-read fails. What was on screen was read
    // BEFORE the write; leaving it under "Current status" is a claim about
    // now that nothing supports.
    let failReads = false;
    installSwitchFetch({
      post: () => {
        failReads = true;
        return ACK;
      },
      readA: () => {
        if (failReads) throw new Error('Network request failed');
        return jsonResponse({});
      },
    });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Athlete A: glove came loose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));

    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expect(within(medicalSection()).queryByText('cleared')).toBeNull();
    expect(screen.queryByText(/ref-for-athlete-a/)).toBeNull();
  });

  test('a switch that succeeds shows the new athlete, with no claim of failure', async () => {
    installSwitchFetch();
    await openAthleteA();

    switchToB();

    expect(await screen.findByText('No medical administrative status recorded yet.')).toBeTruthy();
    expectNothingOfAthleteA();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  test('switching back reads the first athlete again', async () => {
    installSwitchFetch({ readB: () => jsonResponse({ error: 'Service unavailable' }, false) });
    await openAthleteA();
    switchToB();
    await screen.findByText(/medical administrative status could not be read/i);

    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });

    await screen.findByText(/ref-for-athlete-a/);
    expect(within(medicalSection()).getByText('cleared')).toBeTruthy();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  function heldResponse() {
    let release: ((response: Response) => void) | undefined;
    const promise = new Promise<Response>((resolve) => {
      release = resolve;
    });
    return { promise, release: (response: Response) => release?.(response) };
  }

  test('a write for the previous athlete that is refused late does not print their medical status under the new one', async () => {
    // The refusal text is the server's, and it quotes the athlete's status.
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'Athlete A: two rounds of sparring.' } });
    const decisionSection = screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;
    fireEvent.change(within(decisionSection).getByLabelText('Expected outcome'), { target: { value: 'No symptoms.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    held.release(
      jsonResponse({ error: "Cannot act on a recommendation with status 'expired'." }, false),
    );
    await settle();

    expect(screen.queryByText(/Cannot act/)).toBeNull();
    expect(screen.queryByText(/status 'expired'/)).toBeNull();
    expect(screen.getByText('No medical administrative status recorded yet.')).toBeTruthy();
    expect(screen.getByText(PREVIOUS_FAILED)).toBeTruthy();
  });

  test('the same refusal IS shown when the coach is still on that athlete', async () => {
    // The other direction: the guard must not swallow a refusal the coach
    // needs to read.
    installSwitchFetch({
      post: () => jsonResponse({ error: "Cannot act on a recommendation with status 'expired'." }, false),
    });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'Athlete A: two rounds of sparring.' } });
    const decisionSection = screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;
    fireEvent.change(within(decisionSection).getByLabelText('Expected outcome'), { target: { value: 'No symptoms.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));

    expect(await screen.findByText(/Cannot act on a recommendation/)).toBeTruthy();
  });

  test('an incident filed for the previous athlete that lands late is not confirmed under the new one', async () => {
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'Athlete A was struck after the bell.' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    held.release(ACK);
    await settle();

    expect(screen.queryByText('Incident filed -- it is now in the escalation queue.')).toBeNull();
    // The button is not left stuck on "Filing…".
    expect(screen.getByRole('button', { name: 'File Incident Report' })).not.toBeDisabled();
  });

  test('a decision selected for the previous athlete is not attached to a near-miss for the new one', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Related decision (optional)'), { target: { value: 'dec-a' } });
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Athlete B: glove came loose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true);
    });
    const call = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
    const body = JSON.parse(String((call?.[1] as RequestInit).body));
    expect(body.athleteId).toBe('ath-b');
    expect(body.decisionId).toBeUndefined();
  });

  test('a decision selected for evaluation under the previous athlete cannot be evaluated from the new one', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'dec-a' } });
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    fireEvent.click(screen.getByRole('button', { name: 'Evaluate Outcome' }));
    await settle();

    expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });

  test('a slow read for the previous athlete that FAILS late does not wipe the new athlete or show its error', async () => {
    let failA: (() => void) | undefined;
    const heldA = new Promise<Response>((_resolve, reject) => {
      failA = () => reject(new Error('Network request failed for athlete A'));
    });
    installSwitchFetch({ readA: () => heldA });

    render(<DecisionLoopReviewPage />);
    const input = await rosterLoaded();
    fireEvent.change(input, { target: { value: 'ath-a' } });
    fireEvent.change(input, { target: { value: 'ath-b' } });
    await screen.findByText('No medical administrative status recorded yet.');

    failA?.();
    await settle();

    expect(screen.getByText('No medical administrative status recorded yet.')).toBeTruthy();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
    expect(screen.queryByText(/Network request failed for athlete A/)).toBeNull();
  });

  /*
   * Every write on the page, one row each. `submit` fills what the form
   * needs and presses its button while athlete A is selected.
   */
  const WRITES: Array<{ name: string; route: string; submit: () => void; confirmation?: string; draft?: () => string }> = [
    { name: 'Accept a recommendation', route: '/recommendations/decide', submit: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    } },
    { name: 'Record Decision', route: '/shadow/decisions', submit: () => {
      fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'decision for A' } });
      const section = screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;
      fireEvent.change(within(section).getByLabelText('Expected outcome'), { target: { value: 'outcome for A' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    }, draft: () => (screen.getByLabelText('Decision text') as HTMLTextAreaElement).value },
    { name: 'Flag Near-Miss', route: '/shadow/near-misses', submit: () => {
      fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'near miss for A' } });
      fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    }, draft: () => (screen.getByLabelText('Description') as HTMLTextAreaElement).value },
    { name: 'Report Incident', route: '/api/pilot/incidents', submit: () => {
      fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'incident for A' } });
      fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    }, confirmation: 'Incident filed -- it is now in the escalation queue.',
      draft: () => (screen.getByLabelText('What happened') as HTMLTextAreaElement).value },
    { name: 'Behavior Note', route: '/intake/domain-upsert', submit: () => {
      fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'note for A' } });
      fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));
    }, confirmation: 'Note logged.', draft: () => (screen.getByLabelText('Note') as HTMLTextAreaElement).value },
    { name: 'Message Home', route: '/intake/domain-upsert', submit: () => {
      fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'message for A family' } });
      fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    }, confirmation: "Posted to the family's page.", draft: () => (screen.getByLabelText('Message') as HTMLTextAreaElement).value },
    { name: 'Evaluate Outcome', route: '/shadow/decision-outcomes', submit: () => {
      fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'dec-a' } });
      fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'outcome notes for A' } });
      fireEvent.click(screen.getByRole('button', { name: 'Evaluate Outcome' }));
    }, draft: () => (screen.getByLabelText('Notes') as HTMLTextAreaElement).value },
  ];

  test.each(WRITES)('$name refused late: the server text about the previous athlete is withheld, and the coach is still told', async ({ route, submit }) => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();

    submit();
    await waitFor(() => {
      const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST');
      expect(String(post?.[0])).toContain(route);
    });
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    held.release(jsonResponse({ error: 'SERVER-TEXT-ABOUT-ATHLETE-A is restricted' }, false));
    await settle();

    expect(screen.queryByText(/SERVER-TEXT-ABOUT-ATHLETE-A/)).toBeNull();
    // Not silence: a report or a status that did not land must not vanish.
    expect(screen.getByText(PREVIOUS_FAILED)).toBeTruthy();
    expectNothingOfAthleteA();
  });

  test.each(WRITES)('$name refused while still on that athlete: the server text IS shown', async ({ submit }) => {
    installSwitchFetch({ post: () => jsonResponse({ error: 'SERVER-TEXT-ABOUT-ATHLETE-A is restricted' }, false) });
    await openAthleteA();

    submit();

    expect(await screen.findByText(/SERVER-TEXT-ABOUT-ATHLETE-A/)).toBeTruthy();
    expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
  });

  test.each(WRITES)('$name succeeding late: no confirmation under the new athlete, and the sent draft is not left in the box', async ({ submit, confirmation, draft }) => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();

    submit();
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(true),
    );
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    held.release(ACK);
    await settle();

    if (confirmation) expect(screen.queryByText(confirmation)).toBeNull();
    // It was sent. Left in the box under B it reads as unsent, and one more
    // click would post it against B.
    if (draft) expect(draft()).toBe('');
    expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
    expectNothingOfAthleteA();
    expect(screen.getByText('No medical administrative status recorded yet.')).toBeTruthy();
  });

  test('outcomes loaded late for the previous athlete are dropped, with no error under the new one', async () => {
    const held = heldResponse();
    const fetchMock = jest.fn(async (url: string) => {
      const key = String(url);
      if (key.includes('/decision-outcomes')) return held.promise;
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (key.includes('athleteId=ath-b')) {
        if (key.includes('/medical-status')) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
        if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
        if (key.includes('/decisions')) return jsonResponse({ decisions: [] });
        return jsonResponse({ nearMisses: [] });
      }
      if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [A_RECOMMENDATION] });
      if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
      return jsonResponse({ nearMisses: [A_NEAR_MISS] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await openAthleteA();

    fireEvent.click(screen.getByRole('button', { name: 'Load Outcomes' }));
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    held.release(jsonResponse({ error: 'OUTCOMES-ERROR-FOR-A' }, false));
    await settle();

    expect(screen.queryByText(/OUTCOMES-ERROR-FOR-A/)).toBeNull();
    expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
  });

  test('switching to no athlete clears the previous athlete’s error line', async () => {
    installSwitchFetch({ post: () => jsonResponse({ error: 'SERVER-TEXT-ABOUT-ATHLETE-A' }, false) });
    await openAthleteA();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Athlete A: glove came loose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await screen.findByText(/SERVER-TEXT-ABOUT-ATHLETE-A/);

    fireEvent.change(athletePicker(), { target: { value: '' } });

    await waitFor(() => expect(screen.queryByText(/SERVER-TEXT-ABOUT-ATHLETE-A/)).toBeNull());
  });

  /* -------------------------------------------------------------------------
     DRAFTS BELONG TO THE ATHLETE THEY WERE WRITTEN FOR.

     Every form on this page sends whatever is in its boxes with the athlete
     selected when the button is pressed. Before this, nothing emptied a box on
     a switch: a Message Home written about athlete A went to athlete B's
     family with one click; A's incident could be filed against B. One row per form.
     ----------------------------------------------------------------------- */

  function field<T extends HTMLElement>(label: string, sectionHeading?: string): T {
    if (!sectionHeading) return screen.getByLabelText(label) as T;
    const section = screen.getByRole('heading', { name: sectionHeading }).closest('section') as HTMLElement;
    return within(section).getByLabelText(label) as T;
  }

  function type(label: string, value: string, sectionHeading?: string) {
    fireEvent.change(field(label, sectionHeading), { target: { value } });
  }

  function posts(fetchMock: jest.Mock): Array<{ url: string; body: Record<string, unknown> }> {
    return fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown> }));
  }

  const A_TEXT = 'WRITTEN-ABOUT-ATHLETE-A';

  /**
   * `fill` writes a draft about athlete A without submitting. `values` reads
   * every box of that form back. `press` presses the form's button.
   * `defaults` is what an untouched form holds.
   */
  const FORMS: Array<{
    name: string;
    whatCouldGoWrong: string;
    fill: () => void;
    values: () => string[];
    defaults: string[];
    press: () => void;
  }> = [
    {
      name: 'Message Home',
      whatCouldGoWrong: 'a message about A is sent to B’s family',
      fill: () => {
        type('Message', A_TEXT);
        type('Due by (optional)', '2026-08-05');
      },
      values: () => [
        field<HTMLTextAreaElement>('Message').value,
        field<HTMLInputElement>('Due by (optional)').value,
      ],
      defaults: ['', ''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'Post to Family' })),
    },
    {
      name: 'Behavior & Habit Note',
      whatCouldGoWrong: 'a note about A is logged on B’s record',
      fill: () => type('Note', A_TEXT),
      values: () => [field<HTMLTextAreaElement>('Note').value],
      defaults: [''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'Log Note' })),
    },
    {
      name: 'Report Incident',
      whatCouldGoWrong: 'A’s incident is filed against B, into the escalation queue',
      fill: () => {
        type('What happened', A_TEXT);
        type('Severity', 'critical', 'Report Incident');
        type('When it happened (optional, if not today)', '2026-08-05');
      },
      values: () => [
        field<HTMLTextAreaElement>('What happened').value,
        field<HTMLSelectElement>('Severity', 'Report Incident').value,
        field<HTMLInputElement>('When it happened (optional, if not today)').value,
      ],
      defaults: ['', 'high', ''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' })),
    },
    {
      name: 'Record Decision',
      whatCouldGoWrong: 'a decision about A is recorded for B',
      fill: () => {
        type('Decision text', A_TEXT);
        type('Expected outcome', A_TEXT, 'Decisions');
        type('Link to recommendation (optional)', 'rec-a');
      },
      values: () => [
        field<HTMLTextAreaElement>('Decision text').value,
        field<HTMLTextAreaElement>('Expected outcome', 'Decisions').value,
        field<HTMLSelectElement>('Link to recommendation (optional)').value,
      ],
      defaults: ['', '', ''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'Record Decision' })),
    },
    {
      name: 'Flag Near-Miss',
      whatCouldGoWrong: 'A’s near-miss is flagged on B',
      fill: () => {
        type('Description', A_TEXT);
        type('Severity', 'critical', 'Near-Misses');
        type('Related decision (optional)', 'dec-a');
      },
      values: () => [
        field<HTMLTextAreaElement>('Description').value,
        field<HTMLSelectElement>('Severity', 'Near-Misses').value,
        field<HTMLSelectElement>('Related decision (optional)').value,
      ],
      defaults: ['', 'low', ''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' })),
    },
    {
      name: 'Evaluate a Decision Outcome',
      whatCouldGoWrong: 'A’s observation ids and notes are attached to a decision chosen under B',
      fill: () => {
        type('Decision', 'dec-a');
        type('Match state', 'miss');
        type('Observation IDs (comma-separated)', 'obs-of-athlete-a');
        type('Notes', A_TEXT);
      },
      values: () => [
        field<HTMLSelectElement>('Decision').value,
        field<HTMLSelectElement>('Match state').value,
        field<HTMLInputElement>('Observation IDs (comma-separated)').value,
        field<HTMLTextAreaElement>('Notes').value,
      ],
      defaults: ['', 'match', '', ''],
      press: () => fireEvent.click(screen.getByRole('button', { name: 'Evaluate Outcome' })),
    },
  ];

  /** Nothing A wrote may be in any request made while B is selected. */
  function expectNoRequestCarriesAthleteA(fetchMock: jest.Mock) {
    for (const post of posts(fetchMock)) {
      const sent = JSON.stringify(post.body);
      expect(sent).not.toContain(A_TEXT);
      expect(sent).not.toContain('obs-of-athlete-a');
      expect(sent).not.toContain('rec-a');
      expect(sent).not.toContain('dec-a');
      expect(sent).not.toContain('cleared');
      expect(sent).not.toContain('critical');
      expect(sent).not.toContain('2026-08-05');
    }
  }

  /* THE DUE DATE IS A SECOND WRITE, and a switch can land between or during
     the two. In both cases the date still goes up for A (it is bound to A's
     acknowledged note), and nothing about it is printed under B. */
  describe('a family message with a due date, and a switch mid-flight', () => {
    function postsTo(fetchMock: jest.Mock, path: string) {
      return posts(fetchMock).filter((p) => p.url.includes(path));
    }

    test('switch while the NOTE write is out: the due date is still attached to A’s note, and nothing is printed under B', async () => {
      const held = heldResponse();
      const fetchMock = installSwitchFetch({
        post: (url) => (url.includes('/domain-upsert') ? held.promise : ACK),
      });
      await openAthleteA();
      type('Message', A_TEXT);
      type('Due by (optional)', '2026-08-05');
      fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
      await screen.findByRole('button', { name: 'Posting…' });

      switchToB();
      await screen.findByText('No medical administrative status recorded yet.');
      held.release(ACK);
      await settle();

      expect(postsTo(fetchMock, '/parent-tasks').map((p) => p.body)).toEqual([
        { note_id: 'obs-1', athlete_id: 'ath-a', due_date: '2026-08-05' },
      ]);
      expect(screen.queryByText(/Posted to the family/)).toBeNull();
      expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
      // A's drafts are cleared for A, not left to be posted again.
      fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
      await screen.findByText(/ref-for-athlete-a/);
      expect(field<HTMLTextAreaElement>('Message').value).toBe('');
      expect(field<HTMLInputElement>('Due by (optional)').value).toBe('');
    });

    test('switch while the TASK write is out: its answer is not printed under B; a refusal is flagged as the previous athlete’s', async () => {
      const held = heldResponse();
      installSwitchFetch({
        post: (url) => (url.includes('/parent-tasks') ? held.promise : ACK),
      });
      await openAthleteA();
      type('Message', A_TEXT);
      type('Due by (optional)', '2026-08-05');
      fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
      await screen.findByRole('button', { name: 'Posting…' });

      switchToB();
      await screen.findByText('No medical administrative status recorded yet.');
      held.release(jsonResponse({ error: 'Forbidden: role may not set a parent task' }, false));

      await screen.findByText(PREVIOUS_FAILED);
      expect(screen.queryByText(/Posted to the family/)).toBeNull();
    });

    test('switch while the TASK write is out and it saves: nothing is printed under B and no notice is raised', async () => {
      const held = heldResponse();
      installSwitchFetch({
        post: (url) => (url.includes('/parent-tasks') ? held.promise : ACK),
      });
      await openAthleteA();
      type('Message', A_TEXT);
      type('Due by (optional)', '2026-08-05');
      fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
      await screen.findByRole('button', { name: 'Posting…' });

      switchToB();
      await screen.findByText('No medical administrative status recorded yet.');
      held.release(jsonResponse({ ok: true, task: { due_date: '2026-08-05', completed_at: null } }));
      await settle();

      expect(screen.queryByText(/Posted to the family/)).toBeNull();
      expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
    });
  });

  describe.each(FORMS)('$name: so that never $whatCouldGoWrong', ({ fill, values, defaults, press }) => {
    test('after a switch that succeeds, the form is empty and pressing its button sends nothing of the previous athlete', async () => {
      const fetchMock = installSwitchFetch();
      await openAthleteA();
      fill();
      expect(values()).not.toEqual(defaults);

      switchToB();
      await screen.findByText('No medical administrative status recorded yet.');

      expect(values()).toEqual(defaults);
      press();
      await settle();
      expectNoRequestCarriesAthleteA(fetchMock);
    });

    test('after a switch that FAILS, the same', async () => {
      const fetchMock = installSwitchFetch({ readB: () => jsonResponse({ error: 'Service unavailable' }, false) });
      await openAthleteA();
      fill();

      switchToB();
      await screen.findByText(/medical administrative status could not be read/i);

      expect(values()).toEqual(defaults);
      press();
      await settle();
      expectNoRequestCarriesAthleteA(fetchMock);
    });

    test('while the new athlete is still loading, the same -- there is no window in which the old draft can be sent', async () => {
      const fetchMock = installSwitchFetch({ readB: () => new Promise<Response>(() => {}) });
      await openAthleteA();
      fill();

      switchToB();
      // No waiting for anything: the very next thing the coach does is press.
      expect(values()).toEqual(defaults);
      press();
      await settle();
      expectNoRequestCarriesAthleteA(fetchMock);
    });

    test('on return to the athlete it was written for: kept, even after typing under the other athlete', async () => {
      // The ID box changes the selection on every keystroke, and a coach who
      // picks the wrong name and picks back has not thrown their writing away.
      installSwitchFetch();
      await openAthleteA();
      fill();
      const written = values();

      switchToB();
      await screen.findByText('No medical administrative status recorded yet.');
      // One slot with an owner would lose A's draft right here.
      type('Note', 'typed for B');
      fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
      await screen.findByText(/ref-for-athlete-a/);

      expect(values()).toEqual(written);
    });
  });

  test('a message typed for A and sent from A still goes to A, with A’s text', async () => {
    // The other direction: ownership must not stop the ordinary send.
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page.");
    expect(posts(fetchMock)).toEqual([
      {
        url: expect.stringContaining('/api/pilot/intake/domain-upsert'),
        body: { entity_type: 'coach_note', athlete_id: 'ath-a', payload: { note_type: 'parent_message', note_text: A_TEXT } },
      },
    ]);
  });

  test('two athletes whose ids share a prefix: each keeps its own draft and sends only its own', async () => {
    // "ath-a" and "ath-ab" are both on the roster; the coach moves between them.
    const fetchMock = installSwitchFetch();
    render(<DecisionLoopReviewPage />);
    const idBox = await rosterLoaded();

    fireEvent.change(idBox, { target: { value: 'ath-a' } });
    await screen.findByText("Post to the Family's Page");
    type('Message', A_TEXT);

    fireEvent.change(idBox, { target: { value: 'ath-ab' } });
    expect(field<HTMLTextAreaElement>('Message').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    await settle();
    expect(posts(fetchMock)).toHaveLength(0);

    type('Message', 'written for ath-ab');
    fireEvent.change(idBox, { target: { value: 'ath-a' } });
    // Back on ath-a: its own draft, never ath-ab's.
    expect(field<HTMLTextAreaElement>('Message').value).toBe(A_TEXT);
    fireEvent.change(idBox, { target: { value: 'ath-ab' } });
    expect(field<HTMLTextAreaElement>('Message').value).toBe('written for ath-ab');

    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    expect(posts(fetchMock)[0].body).toEqual({
      entity_type: 'coach_note',
      athlete_id: 'ath-ab',
      payload: { note_type: 'parent_message', note_text: 'written for ath-ab' },
    });
  });

  test('a late success for the previous athlete does not wipe what the coach has typed for the new one', async () => {
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    type('Message', 'written for B');

    held.release(ACK);
    await settle();

    expect(field<HTMLTextAreaElement>('Message').value).toBe('written for B');
    expect(screen.queryByText("Posted to the family's page.")).toBeNull();
  });

  test('a late success clears only what it sent: text retyped for the same athlete since is kept', async () => {
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type('Note', 'first note');
    fireEvent.click(screen.getByRole('button', { name: 'Log Note' }));
    type('Note', 'a second note, typed while the first was still out');

    held.release(ACK);
    await screen.findByText('Note logged.');

    expect(field<HTMLTextAreaElement>('Note').value).toBe('a second note, typed while the first was still out');
  });

  test.each([
    ['Report Incident', 'What happened', 'File Incident Report', 'Filing…', 'Incident filed -- it is now in the escalation queue.'],
    ['Behavior Note', 'Note', 'Log Note', 'Logging…', 'Note logged.'],
    ['Message Home', 'Message', 'Post to Family', 'Posting…', "Posted to the family's page."],
  ])('%s still out for the previous athlete does not lock the new athlete’s form, and stays locked for its own', async (_name, label, button, busyLabel, confirmation) => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type(label, A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: button }));
    await screen.findByRole('button', { name: busyLabel });

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    expect(screen.getByRole('button', { name: button })).not.toBeDisabled();

    // Back on A, the one that is out is still out: no second submission.
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    const forA = await screen.findByRole('button', { name: busyLabel });
    expect(forA).toBeDisabled();
    fireEvent.click(forA);
    expect(posts(fetchMock)).toHaveLength(1);

    held.release(ACK);
    await screen.findByText(confirmation);
    expect(screen.getByRole('button', { name: button })).not.toBeDisabled();
  });

  /* -------------------------------------------------------------------------
     Never, in any commit: not "gone by the time the test looks".
     ----------------------------------------------------------------------- */

  const OF_ATHLETE_A = [
    'ref-for-athlete-a',
    'Athlete A: return to light sparring.',
    'Athlete A: cleared for pad work.',
    'Athlete A: slipped on the apron.',
  ];

  function commitsShowingAUnder(selected: string) {
    return committed
      .filter((commit) => commit.selected === selected)
      .filter((commit) => OF_ATHLETE_A.some((text) => commit.text.includes(text)));
  }

  test.each([
    ['the dropdown', () => fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-b' } })],
  ])('switching by %s: no commit ever has the new athlete selected with the previous athlete’s records on screen', async (_how, doSwitch) => {
    installSwitchFetch();
    await openAthleteA();
    await screen.findByRole('option', { name: 'Athlete B' });
    // The probe is live: it saw A's records under A.
    expect(commitsShowingAUnder('ath-a').length).toBeGreaterThan(0);
    committed.length = 0;

    doSwitch();
    await screen.findByText('No medical administrative status recorded yet.');

    expect(committed.some((commit) => commit.selected === 'ath-b')).toBe(true);
    expect(commitsShowingAUnder('ath-b')).toEqual([]);
  });

  test('no commit has the new athlete selected with the previous athlete’s error line, confirmation or status still up', async () => {
    installSwitchFetch({ post: () => jsonResponse({ error: 'SERVER-TEXT-ABOUT-ATHLETE-A' }, false) });
    await openAthleteA();
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Athlete A: glove came loose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await screen.findByText(/SERVER-TEXT-ABOUT-ATHLETE-A/);
    committed.length = 0;

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    const underB = committed.filter((commit) => commit.selected === 'ath-b');
    expect(underB.length).toBeGreaterThan(0);
    expect(underB.filter((commit) => commit.text.includes('SERVER-TEXT-ABOUT-ATHLETE-A'))).toEqual([]);
  });

  test('a write for the previous athlete that resolves in the same tick as the switch is not treated as the new selection’s', async () => {
    // The refs move in the selection event, not in an effect after it.
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'incident for A' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    await act(async () => {
      fireEvent.change(athletePicker(), { target: { value: 'ath-b' } });
      held.release(ACK);
      await Promise.resolve();
    });
    await screen.findByText('No medical administrative status recorded yet.');
    await settle();

    expect(screen.queryByText('Incident filed -- it is now in the escalation queue.')).toBeNull();
    expect(committed.filter((c) => c.selected === 'ath-b' && c.text.includes('Incident filed'))).toEqual([]);
  });

  /* -------------------------------------------------------------------------
     A 200 that does not carry the envelope is not "nothing on record".
     ----------------------------------------------------------------------- */

  const unparseable = () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response;

  /** B's four reads, each overridable by route fragment. */
  function installReadsForB(overrides: Record<string, () => Response>) {
    const fetchMock = jest.fn(async (url: string) => {
      const key = String(url);
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      for (const [fragment, responder] of Object.entries(overrides)) {
        if (key.includes(fragment)) return responder();
      }
      if (key.includes('/medical-status')) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
      if (key.includes('/decisions?')) return jsonResponse({ decisions: [] });
      if (key.includes('/near-misses')) return jsonResponse({ nearMisses: [] });
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  }

  const B_STATUS = { ...A_STATUS, status_id: 'st-b', athlete_id: 'ath-b', source_reference: null };

  const MALFORMED_READS: Array<[string, string, () => Response]> = [
    ['medical status: body will not parse', '/medical-status', unparseable],
    ['medical status: no `status` key', '/medical-status', () => jsonResponse({ ok: true })],
    ['medical status: `status` is a string', '/medical-status', () => jsonResponse({ status: 'cleared', effectiveStatus: 'cleared' })],
    ['medical status: a row with an unknown status value', '/medical-status', () => jsonResponse({ status: { status: 'fine' }, effectiveStatus: 'fine' })],
    ['medical status: a WHOLE row whose status is not one of the four', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status: 'fine' }, effectiveStatus: 'fine' })],
    ['medical status: ok is 0', '/medical-status', () => jsonResponse({ ok: 0, status: null, effectiveStatus: 'no_record' })],
    ['medical status: ok is the string "false"', '/medical-status', () => jsonResponse({ ok: 'false', status: null, effectiveStatus: 'no_record' })],
    ['medical status: ok is null beside an error', '/medical-status', () => jsonResponse({ ok: null, error: 'upstream timeout', status: null, effectiveStatus: 'no_record' })],
    ['medical status: ok is "error" beside a whole row', '/medical-status', () => jsonResponse({ ok: 'error', status: B_STATUS, effectiveStatus: 'cleared' })],
    ['recommendations: ok is missing-as-false', '/recommendations', () => jsonResponse({ ok: 0, recommendations: [] })],
    ['medical status: body is an array', '/medical-status', () => jsonResponse([])],
    // "cleared" and nothing else used to render "Current status: cleared --
    // Set by undefined (undefined) at undefined".
    ['medical status: a row with only a status', '/medical-status', () => jsonResponse({ ok: true, status: { status: 'cleared' }, effectiveStatus: 'cleared' })],
    ['medical status: a row for a DIFFERENT athlete', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, athlete_id: 'ath-a' }, effectiveStatus: 'cleared' })],
    ['medical status: no status_id', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status_id: undefined }, effectiveStatus: 'cleared' })],
    ['medical status: blank set_by_account_id', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, set_by_account_id: ' ' }, effectiveStatus: 'cleared' })],
    ['medical status: no set_by_role', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, set_by_role: undefined }, effectiveStatus: 'cleared' })],
    ['medical status: no effective_at', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, effective_at: null }, effectiveStatus: 'cleared' })],
    ['medical status: source_reference is a number', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, source_reference: 7 }, effectiveStatus: 'cleared' })],
    // The status printed is the route's effectiveStatus, and only when it
    // agrees with the row it came with. Each of these is a whole, valid row
    // (or a valid "no row") beside an effectiveStatus that is absent or
    // contradicts it.
    ['medical status: a cleared row with NO effectiveStatus', '/medical-status', () => jsonResponse({ status: B_STATUS })],
    ['medical status: no row with NO effectiveStatus', '/medical-status', () => jsonResponse({ status: null })],
    ['medical status: no row beside effectiveStatus "cleared"', '/medical-status', () => jsonResponse({ status: null, effectiveStatus: 'cleared' })],
    ['medical status: a cleared row beside effectiveStatus "no_record"', '/medical-status', () => jsonResponse({ status: B_STATUS, effectiveStatus: 'no_record' })],
    ['medical status: a restricted row beside effectiveStatus "cleared"', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status: 'restricted' }, effectiveStatus: 'cleared' })],
    ['medical status: a cleared row beside effectiveStatus "restricted"', '/medical-status', () => jsonResponse({ status: B_STATUS, effectiveStatus: 'restricted' })],
    ['medical status: a pending row beside effectiveStatus "cleared_expired"', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status: 'pending' }, effectiveStatus: 'cleared_expired' })],
    ['medical status: a not_cleared row beside effectiveStatus "cleared_expired"', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status: 'not_cleared' }, effectiveStatus: 'cleared_expired' })],
    ['medical status: a restricted row beside effectiveStatus "cleared_expired"', '/medical-status', () => jsonResponse({ status: { ...B_STATUS, status: 'restricted' }, effectiveStatus: 'cleared_expired' })],
    ['medical status: a cleared row beside an effectiveStatus that is no known word', '/medical-status', () => jsonResponse({ status: B_STATUS, effectiveStatus: 'CLEARED' })],
    ['medical status: a cleared row beside an effectiveStatus that is not a string', '/medical-status', () => jsonResponse({ status: B_STATUS, effectiveStatus: true })],
    ['recommendations: body will not parse', '/recommendations', unparseable],
    ['recommendations: no list', '/recommendations', () => jsonResponse({ ok: true })],
    ['recommendations: list is null', '/recommendations', () => jsonResponse({ recommendations: null })],
    ['recommendations: a null entry', '/recommendations', () => jsonResponse({ recommendations: [null] })],
    ['decisions: body will not parse', '/decisions?', unparseable],
    ['decisions: no list', '/decisions?', () => jsonResponse({})],
    ['near-misses: body will not parse', '/near-misses', unparseable],
    ['near-misses: list is an object', '/near-misses', () => jsonResponse({ nearMisses: {} })],
    ['recommendations: a row with no text', '/recommendations', () => jsonResponse({ recommendations: [{ recommendation_id: 'r1', status: 'provisional' }] })],
    ['decisions: a row with no text', '/decisions?', () => jsonResponse({ decisions: [{ decision_id: 'd1' }] })],
    ['near-misses: a row with no description', '/near-misses', () => jsonResponse({ nearMisses: [{ near_miss_id: 'n1', severity: 'low' }] })],
  ];

  test.each(MALFORMED_READS)('%s: all four panels are unreadable, and none says "none on record"', async (_name, fragment, responder) => {
    installReadsForB({ [fragment]: responder });
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });

    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Recommendations could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Decisions could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Near-misses could not be read/i)).toBeTruthy();
    expect(screen.queryByText('No medical administrative status recorded yet.')).toBeNull();
    expect(screen.queryByText('No recommendations yet.')).toBeNull();
    expect(screen.queryByText('No decisions recorded yet.')).toBeNull();
    expect(screen.queryByText('No near-misses flagged yet.')).toBeNull();
    // And no status value is printed from a row that could not be read.
    expect(screen.queryByText('cleared')).toBeNull();
    expect(screen.queryByText(/Set by/)).toBeNull();
  });

  test('a complete status row for the athlete asked about is shown, null reference and all', async () => {
    installReadsForB({ '/medical-status': () => jsonResponse({ ok: true, status: B_STATUS, effectiveStatus: 'cleared' }) });
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });

    expect(await screen.findByText(/Set by organization admin,/)).toBeTruthy();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  // A lapsed clearance is still STORED as 'cleared' -- the record of who
  // cleared this athlete must not vanish -- and the route says so beside it:
  // effectiveStatus 'cleared_expired', which is what the gates act on. This
  // panel printed the stored word, so a coach read "cleared" on the screen
  // they check before contact work while the gate refused. Words and rung:
  // OD-2026-10-01-007 section 4.
  describe('a lapsed clearance beside a current one', () => {
    // Issue #1474: the sentence no longer says recommendations are blocked.
    const LAPSED_SENTENCE = 'This clearance passed its end date.';
    const LAPSED_ROW = { ...B_STATUS, expires_at: '2026-09-01 10:00:00+00' };

    async function openB(body: Record<string, unknown>) {
      installReadsForB({ '/medical-status': () => jsonResponse(body) });
      render(<DecisionLoopReviewPage />);
      fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });
      await screen.findByText(/Set by organization admin,/);
      return within(medicalSection());
    }

    test('current: the badge reads "cleared" on the cleared rung, with no lapsed sentence', async () => {
      const panel = await openB({ status: B_STATUS, effectiveStatus: 'cleared' });

      const badge = panel.getByText('cleared');
      expect(badge.className).toContain('badge--cleared');
      expect(panel.queryByText('clearance expired')).toBeNull();
      expect(panel.queryByText(LAPSED_SENTENCE)).toBeNull();
    });

    test('lapsed: the badge reads "clearance expired" on the amber rung, the sentence is shown, and nothing reads "cleared"', async () => {
      const panel = await openB({ status: LAPSED_ROW, effectiveStatus: 'cleared_expired' });

      const badge = panel.getByText('clearance expired');
      expect(badge.className).toContain('badge--restricted');
      expect(badge.className).not.toContain('badge--cleared');
      expect(badge.className).not.toContain('badge--locked');
      expect(panel.getByText(LAPSED_SENTENCE)).toBeTruthy();
      // The stored word and the raw enum are both kept off the panel. The
      // only "cleared" left in the section is the form's own <option>.
      expect(panel.queryByText('cleared')).toBeNull();
      expect(panel.queryByText('cleared_expired')).toBeNull();
      expect(medicalSection().querySelector('.badge--cleared')).toBeNull();
      // Who cleared this athlete, and when, is still on the record.
      expect(panel.getByText(/Set by organization admin, Aug 1, 2026, 6:00 AM/)).toBeTruthy();
      expect(screen.queryByText(/could not be read/i)).toBeNull();
    });

    test.each(['restricted', 'not_cleared', 'pending'])('a stored "%s" is printed when effectiveStatus agrees with it', async (stored) => {
      const panel = await openB({ status: { ...B_STATUS, status: stored }, effectiveStatus: stored });

      expect(panel.getByText(stored)).toBeTruthy();
      expect(panel.queryByText('clearance expired')).toBeNull();
      expect(panel.queryByText(LAPSED_SENTENCE)).toBeNull();
      expect(medicalSection().querySelector('.badge--cleared')).toBeNull();
    });
  });

  // The panel is read when the athlete is selected and after a write. A
  // clearance in force then, and run out since, went on reading "cleared"
  // until the coach did something: the same mismatch with the gate, arrived
  // at by waiting. The athlete on screen is now read again when a clearance
  // in force reaches its end date, and the panel shows what the route answers.
  describe('a clearance that runs out while the screen is open', () => {
    // Issue #1474: the sentence no longer says recommendations are blocked.
    const LAPSED_SENTENCE = 'This clearance passed its end date.';
    const NOW = Date.parse('2026-09-01T15:59:30.000Z');
    // Thirty seconds after NOW, as the route sends it.
    const SOON_ROW = { ...B_STATUS, expires_at: '2026-09-01 16:00:00+00' };
    const STILL_CLEARED = { status: SOON_ROW, effectiveStatus: 'cleared' };
    const NOW_LAPSED = { status: SOON_ROW, effectiveStatus: 'cleared_expired' };

    let answer: () => Response;

    function readsOfB(): number {
      return (global.fetch as unknown as jest.Mock).mock.calls
        .filter(([url]) => String(url).includes('/medical-status?athleteId=ath-b')).length;
    }

    async function pass(ms: number) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    }

    async function openB(first: Record<string, unknown> = STILL_CLEARED) {
      answer = () => jsonResponse(first);
      installReadsForB({ '/medical-status': () => answer() });
      const view = render(<DecisionLoopReviewPage />);
      fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });
      await screen.findByText(/Set by organization admin,/);
      return view;
    }

    function expectStillCleared() {
      const panel = within(medicalSection());
      expect(panel.getByText('cleared').className).toContain('badge--cleared');
      expect(panel.queryByText('clearance expired')).toBeNull();
      expect(panel.queryByText(LAPSED_SENTENCE)).toBeNull();
    }

    function expectLapsed() {
      const panel = within(medicalSection());
      expect(panel.getByText('clearance expired').className).toContain('badge--restricted');
      expect(panel.getByText(LAPSED_SENTENCE)).toBeTruthy();
      expect(panel.queryByText('cleared')).toBeNull();
      expect(medicalSection().querySelector('.badge--cleared')).toBeNull();
    }

    beforeEach(() => {
      jest.useFakeTimers({ now: NOW });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test('with nothing pressed: green "cleared" until the end date, then "clearance expired" and the sentence', async () => {
      await openB();
      expectStillCleared();
      expect(readsOfB()).toBe(1);

      // Not before the end date: nothing is asked and nothing changes.
      await pass(25_000);
      expect(readsOfB()).toBe(1);
      expectStillCleared();

      answer = () => jsonResponse(NOW_LAPSED);
      await pass(6_000);

      expect(readsOfB()).toBe(2);
      expectLapsed();
      expect(screen.queryByText(/could not be read/i)).toBeNull();

      // Once the route has said it lapsed, it is not asked again.
      await pass(120_000);
      expect(readsOfB()).toBe(2);
    });

    test('the page does not decide it from the date: while the route still answers "cleared", the panel stays cleared and asks again', async () => {
      await openB();

      // This device's clock is ahead of the server's.
      await pass(31_000);
      expect(readsOfB()).toBe(2);
      expectStillCleared();

      answer = () => jsonResponse(NOW_LAPSED);
      await pass(30_000);
      expect(readsOfB()).toBe(3);
      expectLapsed();
    });

    test.each<[string, () => Response]>([
      ['is refused', () => jsonResponse({ error: 'Service unavailable' }, false)],
      ['will not parse', () => unparseable()],
      ['comes back with no effectiveStatus', () => jsonResponse({ status: SOON_ROW })],
    ])('a re-read that %s says the status could not be read, not "cleared"; the other panels are left alone; and it asks again', async (_name, failing) => {
      answer = () => jsonResponse(STILL_CLEARED);
      installReadsForB({
        '/medical-status': () => answer(),
        '/recommendations': () => jsonResponse({ recommendations: [A_RECOMMENDATION] }),
      });
      render(<DecisionLoopReviewPage />);
      fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });
      await screen.findAllByText(A_RECOMMENDATION.recommendation_text, { exact: false });

      answer = failing;
      await pass(31_000);

      expect(screen.getByText(/medical administrative status could not be read/i)).toBeTruthy();
      expect(within(medicalSection()).queryByText('cleared')).toBeNull();
      expect(medicalSection().querySelector('.badge--cleared')).toBeNull();
      expect(screen.queryByText(/Set by/)).toBeNull();
      // Only the status is unknown. What the other panels read is still there.
      expect(screen.getAllByText(A_RECOMMENDATION.recommendation_text, { exact: false }).length).toBeGreaterThan(0);
      expect(screen.queryByText(/Recommendations could not be read/i)).toBeNull();
      expect(screen.queryByText(/Decisions could not be read/i)).toBeNull();

      // And it asks again: when the route answers, the panel has its status
      // back with nothing pressed.
      const before = readsOfB();
      answer = () => jsonResponse(NOW_LAPSED);
      await pass(30_000);
      expect(readsOfB()).toBe(before + 1);
      expectLapsed();
      expect(screen.queryByText(/could not be read/i)).toBeNull();
    });

    test('a status that could not be re-read for B says nothing about C', async () => {
      await openBThenC({ ...C_ROW, expires_at: '2026-12-01 16:00:00+00' });

      answer = () => jsonResponse({ error: 'Service unavailable' }, false);
      await pass(31_000);
      expect(screen.getByText(/medical administrative status could not be read/i)).toBeTruthy();

      await switchToC();

      expectStillCleared();
      expect(screen.queryByText(/could not be read/i)).toBeNull();
    });

    // A second athlete, so "the coach has moved on" lands on a panel that is
    // really on screen. C's row is told apart by who set it.
    const C_ROW = { ...B_STATUS, status_id: 'st-c', athlete_id: 'ath-c', set_by_role: 'coach' };
    let answerC: () => Response;

    function readsOf(fragment: string): number {
      return (global.fetch as unknown as jest.Mock).mock.calls.filter(([url]) => String(url).includes(fragment)).length;
    }

    async function openBThenC(rowC: Record<string, unknown>) {
      answer = () => jsonResponse(STILL_CLEARED);
      answerC = () => jsonResponse({ status: rowC, effectiveStatus: 'cleared' });
      installReadsForB({
        '/medical-status?athleteId=ath-b': () => answer(),
        '/medical-status?athleteId=ath-c': () => answerC(),
      });
      render(<DecisionLoopReviewPage />);
      fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });
      await screen.findByText(/Set by organization admin,/);
    }

    async function switchToC() {
      fireEvent.change(athletePicker(), { target: { value: 'ath-c' } });
      await screen.findByText(/Set by coach,/);
    }

    test('an athlete the coach has left is not read again; the one now on screen is, at their own end date, even when it is the same instant', async () => {
      // C's clearance ends at the very instant B's does.
      await openBThenC({ ...C_ROW, expires_at: SOON_ROW.expires_at });
      await switchToC();
      expectStillCleared();

      answer = () => jsonResponse(NOW_LAPSED);
      answerC = () => jsonResponse({ status: { ...C_ROW, expires_at: SOON_ROW.expires_at }, effectiveStatus: 'cleared_expired' });
      await pass(31_000);

      expect(readsOf('/medical-status?athleteId=ath-b')).toBe(1);
      expect(readsOf('/medical-status?athleteId=ath-c')).toBe(2);
      expectLapsed();
      expect(within(medicalSection()).getByText(/Set by coach,/)).toBeTruthy();
    });

    test('a re-read for B still out when the coach changes to C does not paint under C', async () => {
      await openBThenC({ ...C_ROW, expires_at: '2026-12-01 16:00:00+00' });

      let release: (response: Response) => void = () => {};
      answer = () => new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response;
      await pass(31_000);
      expect(readsOf('/medical-status?athleteId=ath-b')).toBe(2);

      await switchToC();
      await act(async () => {
        release(jsonResponse(NOW_LAPSED));
      });
      await pass(1_000);

      // C is in force; B's late answer says lapsed. C's panel still says cleared.
      expectStillCleared();
      expect(within(medicalSection()).getByText(/Set by coach,/)).toBeTruthy();
      expect(screen.queryByText(/could not be read/i)).toBeNull();
    });

    test('a re-read for B that FAILS after the coach changes to C does not blank C', async () => {
      await openBThenC({ ...C_ROW, expires_at: '2026-12-01 16:00:00+00' });

      let release: (response: Response) => void = () => {};
      answer = () => new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response;
      await pass(31_000);

      await switchToC();
      await act(async () => {
        release(jsonResponse({ error: 'Service unavailable' }, false));
      });
      await pass(1_000);

      expectStillCleared();
      expect(screen.queryByText(/could not be read/i)).toBeNull();
    });

    test('an answer that arrives after a newer one does not paint over it', async () => {
      await openB();

      let releaseStale: (response: Response) => void = () => {};
      answer = () => new Promise<Response>((resolve) => { releaseStale = resolve; }) as unknown as Response;
      await pass(31_000);
      expect(readsOfB()).toBe(2);
      expectStillCleared();

      answer = () => jsonResponse(NOW_LAPSED);
      await pass(30_000);
      expect(readsOfB()).toBe(3);
      expectLapsed();

      await act(async () => {
        releaseStale(jsonResponse(STILL_CLEARED));
      });
      await pass(1_000);
      expectLapsed();
    });

    test('nobody pressed anything, so only the status is read again and the rest of the screen is left alone', async () => {
      answer = () => jsonResponse(STILL_CLEARED);
      installReadsForB({
        '/medical-status': () => answer(),
        '/recommendations': () => jsonResponse({ recommendations: [A_RECOMMENDATION] }),
      });
      render(<DecisionLoopReviewPage />);
      fireEvent.change(await rosterLoaded(), { target: { value: 'ath-b' } });
      await screen.findAllByText(A_RECOMMENDATION.recommendation_text, { exact: false });

      answer = () => jsonResponse(NOW_LAPSED);
      await pass(31_000);

      expectLapsed();
      expect(readsOfB()).toBe(2);
      expect(readsOf('/recommendations?athleteId=ath-b')).toBe(1);
      expect(readsOf('/decisions?athleteId=ath-b')).toBe(1);
      expect(readsOf('/near-misses?athleteId=ath-b')).toBe(1);
      // The other panels still show what they showed.
      expect(screen.getAllByText(A_RECOMMENDATION.recommendation_text, { exact: false }).length).toBeGreaterThan(0);
      expect(screen.queryByText(/Recommendations could not be read/i)).toBeNull();
    });

    test('a tablet that slept through the end date asks within a minute of waking, not when its long timer would have run out', async () => {
      const laterRow = { ...B_STATUS, expires_at: '2026-09-01 18:00:00+00' };
      await openB({ status: laterRow, effectiveStatus: 'cleared' });
      await pass(10_000);
      expect(readsOfB()).toBe(1);

      // Asleep for three hours: the wall clock moves, no timer runs.
      jest.setSystemTime(Date.now() + 3 * 60 * 60 * 1000);
      answer = () => jsonResponse({ status: laterRow, effectiveStatus: 'cleared_expired' });
      await pass(60_000);

      expect(readsOfB()).toBe(2);
      expectLapsed();
    });

    test('a far end date is waited for a minute at a time, never with one long delay, and asks nothing early', async () => {
      // Every delay the page asks the (fake) clock for. A wrapper, not a
      // spy: a spy on the fake setTimeout is put back by the file's own
      // restoreAllMocks after the real clock has returned.
      const fakeSetTimeout = global.setTimeout;
      const delays: number[] = [];
      const recording = Object.assign(
        ((handler: () => void, ms?: number) => {
          delays.push(Number(ms ?? 0));
          return fakeSetTimeout(handler, ms);
        }) as unknown as typeof setTimeout,
        fakeSetTimeout,
      );
      global.setTimeout = recording;
      try {
        await openB({ status: { ...B_STATUS, expires_at: '2026-12-01 16:00:00+00' }, effectiveStatus: 'cleared' });

        await pass(5 * 60_000);

        expect(readsOfB()).toBe(1);
        expectStillCleared();
        expect(delays).toContain(60_000);
        expect(Math.max(...delays)).toBeLessThanOrEqual(60_000);
      } finally {
        if (global.setTimeout === recording) global.setTimeout = fakeSetTimeout;
      }
    });

    test.each<[string, Record<string, unknown>]>([
      ['a clearance with no end date', { status: { ...B_STATUS, expires_at: null }, effectiveStatus: 'cleared' }],
      ['a clearance whose end date is not a date', { status: { ...B_STATUS, expires_at: 'not-a-date' }, effectiveStatus: 'cleared' }],
      ['a restricted row with an end date', { status: { ...SOON_ROW, status: 'restricted' }, effectiveStatus: 'restricted' }],
      ['a clearance already lapsed', NOW_LAPSED],
    ])('%s is never read again by itself', async (_name, body) => {
      await openB(body);

      await pass(5 * 60_000);

      expect(readsOfB()).toBe(1);
    });

    test('a screen that has been closed asks nothing', async () => {
      const view = await openB();

      view.unmount();
      await pass(120_000);

      expect(readsOfB()).toBe(1);
    });
  });

  test('outcomes that will not parse are an error, not "No outcomes evaluated yet."', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      const key = String(url);
      if (key.includes('/decision-outcomes')) return unparseable();
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [A_RECOMMENDATION] });
      if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
      return jsonResponse({ nearMisses: [A_NEAR_MISS] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await openAthleteA();

    fireEvent.click(screen.getByRole('button', { name: 'Load Outcomes' }));

    expect(await screen.findByText('Failed to load decision outcomes.')).toBeTruthy();
    expect(screen.queryByText('No outcomes evaluated yet.')).toBeNull();
  });

  test('no commit has the new athlete selected with the previous athlete’s "Incident filed" confirmation up', async () => {
    installSwitchFetch();
    await openAthleteA();
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'incident for A' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    await screen.findByText('Incident filed -- it is now in the escalation queue.');
    committed.length = 0;

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');

    const underB = committed.filter((commit) => commit.selected === 'ath-b');
    expect(underB.length).toBeGreaterThan(0);
    expect(underB.filter((commit) => commit.text.includes('Incident filed'))).toEqual([]);
  });

  test('"Loading…" does not stick when the coach clears the selection while a read is out', async () => {
    installSwitchFetch({ readB: () => new Promise<Response>(() => {}) });
    await openAthleteA();
    switchToB();
    await screen.findByText('Loading…');

    fireEvent.change(athletePicker(), { target: { value: '' } });

    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    expect(screen.getByText('Select an athlete to review their decision loop.')).toBeTruthy();
  });

  test('a late answer for the previous athlete does not switch off the new athlete’s "Loading…"', async () => {
    let releaseA: (() => void) | undefined;
    const heldA = new Promise<Response>((resolve) => {
      releaseA = () => resolve(jsonResponse({}));
    });
    installSwitchFetch({ readA: () => heldA, readB: () => new Promise<Response>(() => {}) });
    render(<DecisionLoopReviewPage />);
    const input = await rosterLoaded();
    fireEvent.change(input, { target: { value: 'ath-a' } });
    fireEvent.change(input, { target: { value: 'ath-b' } });
    await screen.findByText('Loading…');

    releaseA?.();
    await settle();

    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  test('an incident report for A that fails after the coach has typed for B is still in A’s box when they go back', async () => {
    // The page says "go back to them and check". The text has to be there.
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type('What happened', 'Athlete A was struck after the bell.');
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    type('Note', 'typed for B');
    held.release(jsonResponse({ error: 'Service unavailable' }, false));
    await screen.findByText(/Something you submitted for the athlete you were on before did not go through/);

    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    expect(field<HTMLTextAreaElement>('What happened').value).toBe('Athlete A was struck after the bell.');
    // And B's note is B's.
    expect(field<HTMLTextAreaElement>('Note').value).toBe('');
  });

  test('a message that was sent late is not left in A’s box to be sent a second time', async () => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    held.release(ACK);
    await settle();

    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    expect(field<HTMLTextAreaElement>('Message').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    await settle();
    expect(posts(fetchMock)).toHaveLength(1);
  });

  test('a kept link to a record that is not on screen is not sent: what the selector shows is what goes', async () => {
    // On A: a recommendation and a decision chosen. Away and back, and this
    // time A's read fails, so the lists are empty and the selectors read
    // "None". The kept ids must not ride along unseen.
    let failA = false;
    const fetchMock = installSwitchFetch({
      readA: () => {
        if (failA) throw new Error('Network request failed');
        return jsonResponse({});
      },
    });
    await openAthleteA();
    type('Link to recommendation (optional)', 'rec-a');
    type('Related decision (optional)', 'dec-a');
    type('Decision', 'dec-a');
    type('Decision text', 'decision for A');
    type('Expected outcome', 'outcome for A', 'Decisions');
    type('Description', 'near miss for A');

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    failA = true;
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/medical administrative status could not be read/i);

    expect(field<HTMLSelectElement>('Link to recommendation (optional)').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    fireEvent.click(screen.getByRole('button', { name: 'Evaluate Outcome' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(2));
    await settle();

    const sent = posts(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent.find((post) => post.url.includes('/shadow/decisions'))?.body.recommendationId).toBeUndefined();
    expect(sent.find((post) => post.url.includes('/shadow/near-misses'))?.body.decisionId).toBeUndefined();
    expect(sent.some((post) => post.url.includes('/decision-outcomes'))).toBe(false);
  });

  test('and the same link IS sent once its record is back on screen', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();
    type('Link to recommendation (optional)', 'rec-a');
    type('Decision text', 'decision for A');
    type('Expected outcome', 'outcome for A', 'Decisions');

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);

    expect(field<HTMLSelectElement>('Link to recommendation (optional)').value).toBe('rec-a');
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    expect(posts(fetchMock)[0].body).toMatchObject({ athleteId: 'ath-a', recommendationId: 'rec-a', decisionText: 'decision for A' });
  });

  test.each([
    ['Record Decision', () => { type('Decision text', 'decision for A'); type('Expected outcome', 'outcome', 'Decisions'); fireEvent.click(screen.getByRole('button', { name: 'Record Decision' })); },
      () => field<HTMLTextAreaElement>('Decision text').value + field<HTMLTextAreaElement>('Expected outcome', 'Decisions').value],
    ['Flag Near-Miss', () => { type('Description', 'near miss for A'); fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' })); },
      () => field<HTMLTextAreaElement>('Description').value],
    ['Evaluate Outcome', () => { type('Decision', 'dec-a'); type('Observation IDs (comma-separated)', 'obs-1'); type('Notes', 'notes for A'); fireEvent.click(screen.getByRole('button', { name: 'Evaluate Outcome' })); },
      () => field<HTMLInputElement>('Observation IDs (comma-separated)').value + field<HTMLTextAreaElement>('Notes').value],
  ])('%s: what was sent is emptied once the server has it', async (_name, submit, sentFields) => {
    const fetchMock = installSwitchFetch({ post: () => ACK });
    await openAthleteA();

    submit();

    await waitFor(() => expect(posts(fetchMock).length).toBeGreaterThan(0));
    await waitFor(() => expect(sentFields()).toBe(''));
  });

  test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'an athlete id of "%s" is just an id: no draft of the previous athlete under it, and nothing of theirs sent',
    async (oddId) => {
      // The ID box takes any text. Looked up on a plain object, these names
      // find something that is not a draft, and the boxes kept A's text.
      const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
      const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        const key = String(url);
        if (init?.method === 'POST') return acknowledge(key, init);
        if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
        if (key.includes('athleteId=ath-a')) {
          if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
          if (key.includes('/recommendations')) return jsonResponse({ recommendations: [A_RECOMMENDATION] });
          if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
          return jsonResponse({ nearMisses: [A_NEAR_MISS] });
        }
        if (key.includes('/medical-status')) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
        if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
        if (key.includes('/decisions')) return jsonResponse({ decisions: [] });
        return jsonResponse({ nearMisses: [] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      await openAthleteA();
      type('Message', A_TEXT);
      type('What happened', A_TEXT);

      fireEvent.change(athletePicker(), { target: { value: oddId } });
      await screen.findByText('No medical administrative status recorded yet.');

      expect(field<HTMLTextAreaElement>('Message').value).toBe('');
      expect(field<HTMLTextAreaElement>('What happened').value).toBe('');

      // Typing under the odd id and sending carries only what was typed there.
      type('Message', 'for the odd id');
      fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
      await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
      expect(posts(fetchMock)[0].body).toEqual({
        entity_type: 'coach_note',
        athlete_id: oddId,
        payload: { note_type: 'parent_message', note_text: 'for the odd id' },
      });

      // And A's draft is still A's.
      fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
      await screen.findByText(/ref-for-athlete-a/);
      expect(field<HTMLTextAreaElement>('Message').value).toBe(A_TEXT);
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    },
  );

  test('a link to a recommendation that is no longer open is not sent, and the selector does not offer it', async () => {
    let rejected = false;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') {
        if (key.includes('/shadow/near-misses')) rejected = true;
        return acknowledge(key, init);
      }
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
      if (key.includes('/recommendations')) {
        return jsonResponse({ recommendations: [{ ...A_RECOMMENDATION, status: rejected ? 'rejected' : 'provisional' }] });
      }
      if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
      return jsonResponse({ nearMisses: [A_NEAR_MISS] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await openAthleteA();
    type('Link to recommendation (optional)', 'rec-a');
    type('Decision text', 'decision for A');
    type('Expected outcome', 'outcome for A', 'Decisions');

    // A re-read comes back with the recommendation rejected.
    type('Description', 'near miss for A');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await screen.findByText('rejected');
    // A rejected recommendation is not a medical stop (OW25-48 A; lane U1, SC2-2).
    expect(screen.getByText('rejected').closest('.badge')?.className).toContain('badge--restricted');
    expect(screen.getByText('rejected').closest('.badge')?.className).not.toContain('badge--locked');

    expect(field<HTMLSelectElement>('Link to recommendation (optional)').value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    await waitFor(() => expect(posts(fetchMock).some((post) => post.url.includes('/shadow/decisions'))).toBe(true));
    expect(posts(fetchMock).find((post) => post.url.includes('/shadow/decisions'))?.body.recommendationId).toBeUndefined();
  });

  test('a link that was off screen when its decision was sent does not come back afterwards', async () => {
    // Sent as "None" because A's lists could not be read. Once they can be,
    // the old link must not reappear over an emptied form.
    let failReads = false;
    const fetchMock = installSwitchFetch({
      readA: () => {
        if (failReads) throw new Error('Network request failed');
        return jsonResponse({});
      },
    });
    await openAthleteA();
    type('Link to recommendation (optional)', 'rec-a');
    type('Related decision (optional)', 'dec-a');
    type('Decision text', 'decision for A');
    type('Expected outcome', 'outcome for A', 'Decisions');
    type('Description', 'near miss for A');

    failReads = true;
    switchToB();
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/medical administrative status could not be read/i);
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(2));
    await settle();

    failReads = false;
    switchToB();
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);

    expect(field<HTMLSelectElement>('Link to recommendation (optional)').value).toBe('');
    expect(field<HTMLSelectElement>('Related decision (optional)').value).toBe('');
  });

  test('after a send, the selections that went with it are back to their defaults', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    type('Link to recommendation (optional)', 'rec-a');
    type('Decision text', 'decision for A');
    type('Expected outcome', 'outcome for A', 'Decisions');
    fireEvent.click(screen.getByRole('button', { name: 'Record Decision' }));
    await waitFor(() => expect(field<HTMLTextAreaElement>('Decision text').value).toBe(''));
    expect(field<HTMLSelectElement>('Link to recommendation (optional)').value).toBe('');

    type('Description', 'near miss for A');
    type('Severity', 'critical', 'Near-Misses');
    type('Related decision (optional)', 'dec-a');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await waitFor(() => expect(field<HTMLTextAreaElement>('Description').value).toBe(''));
    expect(field<HTMLSelectElement>('Severity', 'Near-Misses').value).toBe('low');
    expect(field<HTMLSelectElement>('Related decision (optional)').value).toBe('');

    type('What happened', 'incident for A');
    type('Severity', 'critical', 'Report Incident');
    type('When it happened (optional, if not today)', '2026-08-05');
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    await screen.findByText('Incident filed -- it is now in the escalation queue.');
    expect(field<HTMLSelectElement>('Severity', 'Report Incident').value).toBe('high');
    expect(field<HTMLInputElement>('When it happened (optional, if not today)').value).toBe('');

    expect(posts(fetchMock).find((post) => post.url.includes('/shadow/decisions'))?.body.recommendationId).toBe('rec-a');
    expect(posts(fetchMock).find((post) => post.url.includes('/near-misses'))?.body).toMatchObject({ decisionId: 'dec-a', severity: 'critical' });
  });

  /* -------------------------------------------------------------------------
     A CONFIRMATION IS PRINTED ONLY FOR A WRITE THE SERVER ACKNOWLEDGED.

     Each handler used to treat any 2xx as success, and a body that would not
     parse as `{}`: an incident report answered by a proxy's HTML page printed
     "Incident filed -- it is now in the escalation queue." The route's own
     success answer (see `acknowledge` above) is now what counts.
     ----------------------------------------------------------------------- */

  const NOT_CONFIRMED = /The server did not confirm this/;

  const unreadable200 = () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response;

  /** Bodies that arrive with a 200 and are not the route's acknowledgement. */
  const NOT_AN_ACKNOWLEDGEMENT: Array<[string, (url: string, init: RequestInit) => Response]> = [
    ['a body that will not parse', unreadable200],
    ['an empty object', () => jsonResponse({ __empty: true, ok: undefined })],
    ['ok:true and nothing else', () => jsonResponse({ ok: true })],
    ['ok that is truthy but not true', (url, init) => {
      const real = acknowledge(url, init);
      return { ok: true, json: async () => ({ ...((await real.json()) as object), ok: 1 }) } as Response;
    }],
    ['the acknowledgement of a write for a DIFFERENT athlete or record', (url) => {
      if (url.includes('/recommendations/decide')) return jsonResponse({ ok: true, recommendation: { recommendation_id: 'another-rec' } });
      if (url.includes('/shadow/decisions')) return jsonResponse({ ok: true, decision: { decision_id: 'd', athlete_id: 'someone-else' } });
      if (url.includes('/shadow/near-misses')) return jsonResponse({ ok: true, nearMiss: { near_miss_id: 'n', athlete_id: 'someone-else' } });
      if (url.includes('/api/pilot/incidents')) return jsonResponse({ ok: true, escalation: { escalation_id: 'e', athlete_id: 'someone-else' } });
      if (url.includes('/intake/domain-upsert')) return jsonResponse({ ok: true, entity_type: 'coach_note', entity_id: 'o', athlete_id: 'someone-else' });
      return jsonResponse({ ok: true, outcome: { outcome_id: 'o', decision_id: 'another-decision' } });
    }],
    ['an acknowledgement with no id in it', (url) => {
      if (url.includes('/recommendations/decide')) return jsonResponse({ ok: true, recommendation: { status: 'accepted' } });
      if (url.includes('/shadow/decisions')) return jsonResponse({ ok: true, decision: { athlete_id: 'ath-a' } });
      if (url.includes('/shadow/near-misses')) return jsonResponse({ ok: true, nearMiss: { athlete_id: 'ath-a' } });
      if (url.includes('/api/pilot/incidents')) return jsonResponse({ ok: true, escalation: { athlete_id: 'ath-a' } });
      if (url.includes('/intake/domain-upsert')) return jsonResponse({ ok: true, entity_type: 'coach_note', entity_id: ' ', athlete_id: 'ath-a' });
      return jsonResponse({ ok: true, outcome: { decision_id: 'dec-a' } });
    }],
  ];

  test.each([
    ['Behavior Note', 'Note', 'Log Note', 'Note logged.'],
    ['Message Home', 'Message', 'Post to Family', "Posted to the family's page."],
  ])('%s: an acknowledgement for some other kind of record is not this write’s', async (_name, label, button, confirmation) => {
    installSwitchFetch({ post: () => jsonResponse({ ok: true, entity_type: 'something_else', entity_id: 'obs-1', athlete_id: 'ath-a' }) });
    await openAthleteA();

    type(label, A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: button }));

    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();
    expect(screen.queryByText(confirmation)).toBeNull();
    expect(field<HTMLTextAreaElement>(label).value).toBe(A_TEXT);
  });

  test('a not-confirmed write re-reads the athlete, so "check" has something to check, and the line stays up', async () => {
    // The write DID land; only the answer was lost. (A near-miss: the fixture
    // answers the next medical-status read as restricted once any write has
    // been sent, so the re-read is visible on screen.)
    let written = false;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') {
        written = true;
        return unreadable200();
      }
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (key.includes('/medical-status')) return jsonResponse({ status: { ...A_STATUS, status: written ? 'restricted' : 'cleared' }, effectiveStatus: written ? 'restricted' : 'cleared' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
      if (key.includes('/decisions')) return jsonResponse({ decisions: [] });
      return jsonResponse({ nearMisses: [] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-a' } });
    await within(medicalSection()).findByText('cleared');

    type('Description', 'near miss for A');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));

    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();
    expect(await within(medicalSection()).findByText('restricted')).toBeTruthy();
    expect(within(medicalSection()).queryByText('cleared')).toBeNull();
    expect(screen.getByText(NOT_CONFIRMED)).toBeTruthy();
  });

  test.each([
    ['is refused', () => jsonResponse({ error: 'Service unavailable' }, false)],
    ['throws', () => { throw new Error('Network request failed'); }],
  ])('a not-confirmed write whose verification read %s: the exact line stays, the panels are unreadable, no confirmation, the draft is kept', async (_how, failedRead) => {
    let written = false;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') {
        written = true;
        return unreadable200();
      }
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (written) return failedRead();
      if (key.includes('/medical-status')) return jsonResponse({ status: A_STATUS, effectiveStatus: 'cleared' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [A_RECOMMENDATION] });
      if (key.includes('/decisions')) return jsonResponse({ decisions: [A_DECISION] });
      return jsonResponse({ nearMisses: [A_NEAR_MISS] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await openAthleteA();

    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    // The verification read has failed: the panels say so...
    expect(await screen.findByText(/medical administrative status could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Recommendations could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Decisions could not be read/i)).toBeTruthy();
    expect(screen.getByText(/Near-misses could not be read/i)).toBeTruthy();
    // ...and the line about the WRITE is still there, word for word.
    expect(
      screen.getByText('The server did not confirm this. It may or may not have gone through: check before sending it again.'),
    ).toBeTruthy();
    expect(screen.queryByText("Posted to the family's page.")).toBeNull();
    expect(field<HTMLTextAreaElement>('Message').value).toBe(A_TEXT);
    expectNothingOfAthleteA();
  });

  test('the not-confirmed line is not erased by ANOTHER write that was already out and then confirms', async () => {
    // Accept and Flag Near-Miss both in flight. Accept comes back unconfirmed;
    // a moment later the near-miss confirms and re-reads the athlete. The
    // line about Accept has to still be there.
    const acceptHeld = heldResponse();
    const nearMissHeld = heldResponse();
    installSwitchFetch({
      post: (url) => (url.includes('/recommendations/decide') ? acceptHeld.promise : nearMissHeld.promise),
    });
    await openAthleteA();
    type('Description', 'near miss for A');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));

    acceptHeld.release(unreadable200());
    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();

    nearMissHeld.release(ACK);
    await waitFor(() => expect(field<HTMLTextAreaElement>('Description').value).toBe(''));
    await settle();

    expect(screen.getByText(NOT_CONFIRMED)).toBeTruthy();
  });

  test('the not-confirmed line goes when a write started AFTER it is confirmed', async () => {
    let confirming = false;
    installSwitchFetch({ post: (url, init) => (confirming ? acknowledge(url, init) : unreadable200()) });
    await openAthleteA();
    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));
    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();

    // The coach checks, and sends again; this time the server answers.
    confirming = true;
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    await screen.findByText("Posted to the family's page.");
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
  });

  test('a not-confirmed answer for the previous athlete, arriving after the switch: the neutral line under the new one, and the draft still there on return', async () => {
    const held = heldResponse();
    installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    type('Message', A_TEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    held.release(unreadable200());

    expect(await screen.findByText(PREVIOUS_FAILED)).toBeTruthy();
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
    expect(screen.queryByText("Posted to the family's page.")).toBeNull();
    expect(field<HTMLTextAreaElement>('Message').value).toBe('');

    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    expect(field<HTMLTextAreaElement>('Message').value).toBe(A_TEXT);
  });

  test('the previous-athlete line is not erased by what happens next under the new athlete', async () => {
    // It used to share the error line, which every read blanks: a write for B
    // that succeeded a moment later wiped the only trace that A's incident
    // report had failed.
    const held = heldResponse();
    installSwitchFetch({
      post: (url, init) => (String(init.body).includes('ath-a') ? held.promise : acknowledge(url, init)),
    });
    await openAthleteA();
    type('What happened', 'incident for A');
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    held.release(jsonResponse({ error: 'Service unavailable' }, false));
    await screen.findByText(PREVIOUS_FAILED);

    // B's own write succeeds and re-reads B.
    type('Description', 'near miss for B');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await waitFor(() => expect(field<HTMLTextAreaElement>('Description').value).toBe(''));
    await settle();

    expect(screen.getByText(PREVIOUS_FAILED)).toBeTruthy();

    // It goes when the coach changes the selection.
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    expect(screen.queryByText(PREVIOUS_FAILED)).toBeNull();
  });

  describe.each(WRITES)('$name', ({ submit, confirmation, draft }) => {
    test.each(NOT_AN_ACKNOWLEDGEMENT)('a 200 carrying %s is not a confirmation: no success line, a visible failure, and the draft is kept', async (_shape, respond) => {
      const fetchMock = installSwitchFetch({ post: (url, init) => respond(url, init) });
      await openAthleteA();

      submit();
      const before = draft ? draft() : undefined;

      expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();
      expect(posts(fetchMock)).toHaveLength(1);
      if (confirmation) expect(screen.queryByText(confirmation)).toBeNull();
      // What was written is still there to send again or to check against.
      if (draft) {
        expect(draft()).toBe(before);
        expect(draft()).not.toBe('');
      }
    });

    test('a 200 that says ok:false is a refusal, shown as one', async () => {
      installSwitchFetch({ post: () => jsonResponse({ ok: false, error: 'REFUSED-UNDER-200' }) });
      await openAthleteA();

      submit();

      expect(await screen.findByText('REFUSED-UNDER-200')).toBeTruthy();
      if (confirmation) expect(screen.queryByText(confirmation)).toBeNull();
    });

    test('the route’s real acknowledgement is a success: no failure line', async () => {
      const fetchMock = installSwitchFetch();
      await openAthleteA();

      submit();

      await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
      if (confirmation) expect(await screen.findByText(confirmation)).toBeTruthy();
      else await settle();
      expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
      expect(screen.queryByText(/^Failed to /)).toBeNull();
    });
  });

  test.each([
    ['Note', 'Log Note', 'Note logged.'],
    ['Message', 'Post to Family', "Posted to the family's page."],
  ])('an id typed with a trailing space: the route trims it, and its acknowledgement for the trimmed id still counts (%s)', async (label, button, confirmation) => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') {
        return jsonResponse({ ok: true, entity_type: 'coach_note', entity_id: 'obs-1', athlete_id: 'ath-z' });
      }
      if (key.includes('/api/pilot/athletes/list')) return jsonResponse({ items: TEST_ROSTER });
      if (key.includes('/medical-status')) return jsonResponse({ status: null, effectiveStatus: 'no_record' });
      if (key.includes('/recommendations')) return jsonResponse({ recommendations: [] });
      if (key.includes('/decisions')) return jsonResponse({ decisions: [] });
      return jsonResponse({ nearMisses: [] });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-z ' } });
    await screen.findByText('No medical administrative status recorded yet.');

    type(label, 'some text');
    fireEvent.click(screen.getByRole('button', { name: button }));

    expect(await screen.findByText(confirmation)).toBeTruthy();
  });

  test('Accept: the right recommendation in the right decided state, but for ANOTHER athlete, is not the acknowledgement', async () => {
    installSwitchFetch({
      post: () => jsonResponse({ ok: true, recommendation: { recommendation_id: 'rec-a', athlete_id: 'someone-else', status: 'accepted' } }),
    });
    await openAthleteA();

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));

    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();
  });

  test('Accept: a row for the right recommendation that is NOT in the decided state is not the acknowledgement', async () => {
    installSwitchFetch({ post: () => jsonResponse({ ok: true, recommendation: { recommendation_id: 'rec-a', athlete_id: 'ath-a', status: 'provisional' } }) });
    await openAthleteA();

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));

    expect(await screen.findByText(NOT_CONFIRMED)).toBeTruthy();
  });

  /* UXB-15: AN ERROR SHOWS UNDER THE FORM IT CAME FROM. It used to print in
     the picker header, several panels above, where a coach scrolled down to
     Report Incident could not see that it had not gone in. */
  const FORM_HEADING: Record<string, string> = {
    'Accept a recommendation': 'Recommendations',
    'Record Decision': 'Decisions',
    'Flag Near-Miss': 'Near-Misses',
    'Report Incident': 'Report Incident',
    'Behavior Note': 'Behavior & Habit Note',
    'Message Home': "Post to the Family's Page",
    'Evaluate Outcome': 'Evaluate a Decision Outcome',
  };

  test.each(WRITES)('$name: a refusal shows under its own form, not at the top of the page', async ({ name, submit }) => {
    installSwitchFetch({ post: () => jsonResponse({ error: 'REFUSED-HERE' }, false) });
    await openAthleteA();

    submit();

    const line = await screen.findByText('REFUSED-HERE');
    expect(line).toHaveAttribute('role', 'alert');
    expect(athletePicker().closest('section')).not.toContainElement(line);
    const heading = within(line.closest('section') as HTMLElement).getByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent(FORM_HEADING[name]!);
  });

  test('records that would not read offer Check again, which reads them again and keeps what was typed (UXB-13)', async () => {
    let fail = true;
    installSwitchFetch({ readA: () => (fail ? Promise.reject(new Error('Network down')) : Promise.resolve(jsonResponse({}))) });
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-a' } });
    await screen.findByText(/medical administrative status could not be read/);
    fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'typed before the retry' } });

    fail = false;
    fireEvent.click(within(athletePicker().closest('section') as HTMLElement).getByRole('button', { name: 'Check again' }));

    await screen.findByText(/ref-for-athlete-a/);
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(screen.getByLabelText('Decision text')).toHaveValue('typed before the retry');
  });

  test('Load Outcomes says it is reading, and a failed read shows under that decision (UXB-38, UXB-15)', async () => {
    const base = installSwitchFetch();
    const held = heldResponse();
    global.fetch = jest.fn((url: string, init?: RequestInit) =>
      (String(url).includes('/decision-outcomes?') ? held.promise : base(url, init))) as unknown as typeof fetch;
    await openAthleteA();

    const load = screen.getByRole('button', { name: 'Load Outcomes' });
    fireEvent.click(load);
    expect(load).toHaveTextContent('Loading outcomes…');
    expect(load).toBeDisabled();

    held.release(jsonResponse({ error: 'OUTCOMES-DOWN' }, false));
    const line = await screen.findByText('OUTCOMES-DOWN');
    expect(line.closest('article')).toHaveTextContent('Athlete A: cleared for pad work.');
    expect(load).toHaveTextContent('Load Outcomes');
  });

  test('Load Outcomes that fails and then works: the failure is gone from that decision', async () => {
    const base = installSwitchFetch();
    let fail = true;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (!String(url).includes('/decision-outcomes?')) return base(url, init);
      return Promise.resolve(fail ? jsonResponse({ error: 'OUTCOMES-DOWN' }, false) : jsonResponse({ outcomes: [] }));
    }) as unknown as typeof fetch;
    await openAthleteA();

    fireEvent.click(screen.getByRole('button', { name: 'Load Outcomes' }));
    await screen.findByText('OUTCOMES-DOWN');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Load Outcomes' }));
    await screen.findByText('No outcomes evaluated yet.');
    expect(screen.queryByText('OUTCOMES-DOWN')).toBeNull();
  });

  test('a refused incident, sent again and filed: the refusal is gone from under it', async () => {
    let refuse = true;
    installSwitchFetch({ post: (url, init) => (url.includes('/api/pilot/incidents') && refuse
      ? jsonResponse({ error: 'INCIDENT-REFUSED' }, false)
      : acknowledge(url, init)) });
    await openAthleteA();

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'incident for A' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    await screen.findByText('INCIDENT-REFUSED');
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    await screen.findByText('Incident filed -- it is now in the escalation queue.');
    expect(screen.queryByText('INCIDENT-REFUSED')).toBeNull();
  });

  test('an incident not-confirmed line is not erased by another form write or by a failed outcomes read', async () => {
    const base = installSwitchFetch({ post: (url, init) => (url.includes('/api/pilot/incidents')
      // A 200 that is not the route's acknowledgement: not confirmed.
      ? jsonResponse({ ok: true })
      : acknowledge(url, init)) });
    global.fetch = jest.fn((url: string, init?: RequestInit) =>
      (String(url).includes('/decision-outcomes?') ? Promise.resolve(jsonResponse({ error: 'OUTCOMES-DOWN' }, false)) : base(url, init))) as unknown as typeof fetch;
    await openAthleteA();
    const incidentSection = () => screen.getByRole('heading', { name: 'Report Incident' }).closest('section') as HTMLElement;

    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'incident for A' } });
    fireEvent.click(screen.getByRole('button', { name: 'File Incident Report' }));
    await waitFor(() => expect(within(incidentSection()).getByText(/The server did not confirm this/)).toBeInTheDocument());

    // Another form's write lands; another read fails.
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'near miss for A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await screen.findByText('Near-miss flagged.');
    fireEvent.click(screen.getByRole('button', { name: 'Load Outcomes' }));
    await screen.findByText('OUTCOMES-DOWN');

    expect(within(incidentSection()).getByText(/The server did not confirm this/)).toBeInTheDocument();
    expect(screen.getByLabelText('What happened')).toHaveValue('incident for A');
  });

  test('with every read failing, the page offers Check again and never says Reload (UXB-05)', async () => {
    installSwitchFetch({ readA: () => Promise.reject(new Error('Network down')) });
    render(<DecisionLoopReviewPage />);
    fireEvent.change(await rosterLoaded(), { target: { value: 'ath-a' } });
    await screen.findByText(/medical administrative status could not be read/);
    await screen.findByText(/Posted notes could not be loaded/);
    await screen.findByText(/observations could not be loaded/);

    expect(document.body.textContent).not.toMatch(/reload/i);
    expect(screen.getAllByRole('button', { name: 'Check again' }).length).toBeGreaterThanOrEqual(3);
  });

  /* UXB-02: THE WRITES THAT USED TO TAKE A DOUBLE TAP (the medical status set
     moved to the Clearance Board, OW25-45 B). Each one is pressed,
     and while its answer is held a second press (or a second submit of its
     form) is sent; only one request may go. Then each says that it landed,
     under its own form. */
  const SIX: Array<{
    name: string;
    route: string;
    fill?: () => void;
    button: () => HTMLElement;
    press: (button: HTMLElement) => void;
    again: (button: HTMLElement) => void;
    done: string;
  }> = [
    { name: 'Accept', route: '/recommendations/decide',
      button: () => screen.getByRole('button', { name: 'Accept' }),
      press: (b) => fireEvent.click(b), again: (b) => fireEvent.click(b), done: 'Recommendation accepted.' },
    { name: 'Reject', route: '/recommendations/decide',
      button: () => screen.getByRole('button', { name: 'Reject' }),
      press: (b) => fireEvent.click(b), again: () => fireEvent.click(screen.getByRole('button', { name: 'Accept' })),
      done: 'Recommendation rejected.' },
    { name: 'Record Decision', route: '/shadow/decisions',
      fill: () => {
        fireEvent.change(screen.getByLabelText('Decision text'), { target: { value: 'decision for A' } });
        const section = screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;
        fireEvent.change(within(section).getByLabelText('Expected outcome'), { target: { value: 'outcome for A' } });
      },
      button: () => screen.getByRole('button', { name: 'Record Decision' }),
      press: (b) => fireEvent.click(b), again: (b) => fireEvent.submit(b.closest('form') as HTMLFormElement),
      done: 'Decision recorded.' },
    { name: 'Flag Near-Miss', route: '/shadow/near-misses',
      fill: () => fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'near miss for A' } }),
      button: () => screen.getByRole('button', { name: 'Flag Near-Miss' }),
      press: (b) => fireEvent.click(b), again: (b) => fireEvent.submit(b.closest('form') as HTMLFormElement),
      done: 'Near-miss flagged.' },
    { name: 'Evaluate Outcome', route: '/shadow/decision-outcomes',
      fill: () => fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'dec-a' } }),
      button: () => screen.getByRole('button', { name: 'Evaluate Outcome' }),
      press: (b) => fireEvent.click(b), again: (b) => fireEvent.submit(b.closest('form') as HTMLFormElement),
      done: 'Outcome recorded.' },
  ];

  test.each(SIX)('$name: a second press while the first is out sends nothing more', async ({ route, fill, button, press, again }) => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();
    const posts = () => fetchMock.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST' && String(c[0]).includes(route));

    fill?.();
    const pressed = button();
    press(pressed);
    await waitFor(() => expect(posts()).toHaveLength(1));
    again(pressed);
    await settle();
    expect(posts()).toHaveLength(1);
    expect(pressed).toBeDisabled();

    held.release(ACK);
    await settle();
    expect(posts()).toHaveLength(1);
    // And the lock lets go once it has answered.
    await waitFor(() => expect(button()).toBeEnabled());
  });

  test.each(SIX)('$name: the lock is this athlete’s, and lets go after a refusal too', async ({ name, route, fill, button, press }) => {
    const held = heldResponse();
    const fetchMock = installSwitchFetch({ post: () => held.promise });
    await openAthleteA();

    fill?.();
    // Held by node: while busy its words change.
    const pressed = button();
    press(pressed);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === 'POST' && String(c[0]).includes(route))).toBe(true),
    );
    expect(pressed).toBeDisabled();
    // Another athlete's form is not locked by A's write. (B has no
    // recommendations, so Accept and Reject are not there to look at.)
    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    if (name !== 'Accept' && name !== 'Reject') expect(pressed).toBeEnabled();
    fireEvent.change(athletePicker(), { target: { value: 'ath-a' } });
    await screen.findByText(/ref-for-athlete-a/);
    // Accept and Reject are drawn again with A's recommendations: a new node, the same words.
    const back = name === 'Accept' || name === 'Reject' ? button() : pressed;
    expect(back).toBeDisabled();

    held.release(jsonResponse({ error: 'Refused.' }, false));
    await waitFor(() => expect(back).toBeEnabled());
  });

  test('a success line for one athlete is gone when the coach moves to another', async () => {
    installSwitchFetch();
    await openAthleteA();
    type('Description', 'near miss for A');
    fireEvent.click(screen.getByRole('button', { name: 'Flag Near-Miss' }));
    await screen.findByText('Near-miss flagged.');

    switchToB();
    await screen.findByText('No medical administrative status recorded yet.');
    expect(screen.queryByText('Near-miss flagged.')).toBeNull();
    expect(screen.queryAllByRole('status').filter((line) => /landed|set\.|recorded\.|flagged\.|accepted\.|rejected\./i.test(line.textContent ?? ''))).toHaveLength(0);
  });

  test.each(SIX)('$name says it landed, under its own form', async ({ fill, button, press, done }) => {
    installSwitchFetch();
    await openAthleteA();

    fill?.();
    const pressed = button();
    press(pressed);

    const line = await screen.findByText(done);
    expect(line).toHaveAttribute('role', 'status');
    expect(line.closest('section')).toBe(pressed.closest('section'));
  });

  // OW25-45 B (Jason): "Coaches and the office" set medical clearance, on the
  // Clearance Board. This page reads and shows the status; it sets nothing.
  test('the Decision Loop offers no way to set clearance, and points to the Clearance Board', async () => {
    const fetchMock = installSwitchFetch();
    await openAthleteA();

    expect(screen.queryByRole('button', { name: 'Set Status' })).toBeNull();
    expect(screen.queryByLabelText('New status')).toBeNull();
    expect(screen.queryByLabelText('Source reference (optional)')).toBeNull();

    const section = medicalSection();
    expect(within(section).getByText('Clearance is set on the Clearance Board.')).toBeTruthy();
    expect(within(section).getByRole('link', { name: 'Open the Clearance Board' })).toHaveAttribute('href', '/coach/sports-medicine');

    await settle();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/shadow/medical-status') && (c[1] as RequestInit | undefined)?.method === 'POST')).toBe(false);
  });
});

// Issue #1474 (Jason, OD-2026-10-10-004 to -007: the coach makes the
// assessment; the app records). The status on file is stated beside the
// Record Decision form as a fact: no warning colour, no acknowledgement, and
// nothing on the page says a decision will be refused or is gated.
describe('the medical status on file, stated beside the Record Decision form', () => {
  const STATUS_ROW = {
    status_id: 'st-1',
    athlete_id: 'ath-1',
    status: 'cleared',
    restriction_flags: {},
    source_reference: null,
    set_by_account_id: 'acct-1',
    set_by_role: 'organization_admin',
    effective_at: '2026-09-01T12:00:00.000Z',
    expires_at: null,
    created_at: '2026-09-01T12:00:00.000Z',
  };
  const statusIs = (row: Record<string, unknown> | null, effectiveStatus: string) => () =>
    jsonResponse({ status: row, effectiveStatus });

  const decisionsSection = () => screen.getByRole('heading', { name: 'Decisions' }).closest('section') as HTMLElement;

  test.each([
    ['none', statusIs(null, 'no_record'), 'Medical status on file: none'],
    ['pending', statusIs({ ...STATUS_ROW, status: 'pending' }, 'pending'), 'Medical status on file: pending'],
    ['restricted', statusIs({ ...STATUS_ROW, status: 'restricted' }, 'restricted'), 'Medical status on file: restricted'],
    ['not cleared', statusIs({ ...STATUS_ROW, status: 'not_cleared' }, 'not_cleared'), 'Medical status on file: not cleared'],
    ['cleared, no end date', statusIs(STATUS_ROW, 'cleared'), 'Medical status on file: cleared'],
    [
      'cleared with an end date',
      statusIs({ ...STATUS_ROW, expires_at: '2026-10-30 16:00:00+00' }, 'cleared'),
      'Medical status on file: cleared, expires October 30, 2026',
    ],
    [
      'a lapsed clearance',
      statusIs({ ...STATUS_ROW, expires_at: '2026-10-01 16:00:00+00' }, 'cleared_expired'),
      'Medical status on file: cleared, expired October 1, 2026',
    ],
    ['a read that failed', () => jsonResponse({ error: 'upstream timeout' }, false), 'Medical status on file: could not be read'],
  ])('%s', async (_label, medicalStatus, line) => {
    installFetch({ medicalStatus });
    await selectAthlete();

    const statusLine = await within(decisionsSection()).findByText(line);
    expect(statusLine.tagName).toBe('P');
    expect(statusLine).toHaveClass('t-muted');
    expect(statusLine.closest('[role="alert"]')).toBeNull();
    // A fact, not a gate: no acknowledgement to tick and no refusal promised.
    expect(within(decisionsSection()).queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record Decision' })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/refuses|gated by|medical gate blocks|checked on every decision/i);
  });

  test('while the status is still being read, the line says so rather than "none"', async () => {
    // A read that never answers in this test: the line must not guess.
    installFetch({ medicalStatus: () => new Promise<Response>(() => {}) as unknown as Response });
    await selectAthlete();

    expect(await within(decisionsSection()).findByText('Medical status on file: reading…')).toBeTruthy();
    expect(screen.queryByText('Medical status on file: none')).toBeNull();
  });

  test('each past decision says what was on file when it was recorded', async () => {
    const decision = {
      decision_id: 'dec-1',
      athlete_id: 'ath-1',
      recommendation_id: null,
      decision_text: 'Easy skipping only today; recheck next session.',
      expected_outcome: 'Calf settles.',
      decided_by_account_id: 'acct-1',
      decided_by_role: 'coach',
      status: 'active',
      decided_at: '2026-10-11T18:00:00.000Z',
    };
    installFetch({
      decisions: () => jsonResponse({
        decisions: [
          { ...decision, medical_status_on_file: 'no_record', medical_status_expires_at: null },
          { ...decision, decision_id: 'dec-2', decision_text: 'Second.', medical_status_on_file: 'cleared_expired', medical_status_expires_at: '2026-10-01 16:00:00+00' },
          // A decision read from a route that does not send the field says nothing about it.
          { ...decision, decision_id: 'dec-3', decision_text: 'Third.' },
        ],
      }),
    });
    await selectAthlete();

    const section = decisionsSection();
    expect(await within(section).findByText('Medical status on file then: none')).toBeTruthy();
    expect(within(section).getByText('Medical status on file then: cleared, expired October 1, 2026')).toBeTruthy();
    expect(within(section).getAllByText(/Medical status on file then:/)).toHaveLength(2);
  });

  test('the page no longer says decisions or recommendations are gated by the medical status', async () => {
    installFetch({ medicalStatus: statusIs({ ...STATUS_ROW, expires_at: '2026-10-01 16:00:00+00' }, 'cleared_expired') });
    await selectAthlete();

    await within(decisionsSection()).findByText(/Medical status on file:/);
    expect(screen.getByText('This clearance passed its end date.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/gated by the athlete|Read-only gate|medical gate blocks/i);
  });
});

describe('a pain report near miss reads as its number only (#1528)', () => {
  const NEAR_MISS = {
    athlete_id: 'ath-1',
    decision_id: null,
    detected_by: 'system',
    created_at: '2026-10-11T18:00:00.000Z',
  };
  const PAIN = {
    ...NEAR_MISS,
    near_miss_id: 'nm-pain',
    description: 'Athlete reported pain in the left shoulder.',
    severity: 'high',
    metadata: { trigger: 'athlete_pain_report', severity_1_10: 6 },
  };
  const OTHER = {
    ...NEAR_MISS,
    near_miss_id: 'nm-other',
    description: 'Slipped on the apron.',
    severity: 'moderate',
    detected_by: 'human',
    metadata: null,
  };

  const row = (description: string) => screen.getByText(description).closest('article') as HTMLElement;

  test('a pain report shows "Pain report 6/10" and no severity word; another near miss keeps its word (#1528)', async () => {
    installFetch({ nearMisses: () => jsonResponse({ nearMisses: [PAIN, OTHER] }) });
    await selectAthlete();
    await screen.findByText(PAIN.description);

    const pain = row(PAIN.description);
    expect(within(pain).getByText('Pain report 6/10 · Oct 11, 2026, 2:00 PM')).toBeTruthy();
    expect(pain.textContent).not.toMatch(/\b(severity|low|moderate|high|critical)\b/i);

    const other = row(OTHER.description);
    expect(within(other).getByText('Severity: moderate · Oct 11, 2026, 2:00 PM')).toBeTruthy();
    expect(other.textContent).not.toMatch(/\/10/);
  });

  test('a pain report with no score on record says so, still with no severity word (#1528)', async () => {
    installFetch({ nearMisses: () => jsonResponse({ nearMisses: [{ ...PAIN, metadata: { trigger: 'athlete_pain_report' } }] }) });
    await selectAthlete();
    await screen.findByText(PAIN.description);

    const pain = row(PAIN.description);
    expect(within(pain).getByText('Pain report, no score · Oct 11, 2026, 2:00 PM')).toBeTruthy();
    expect(pain.textContent).not.toMatch(/\b(severity|high)\b/i);
  });
});

// A saved decision's time reads in gym time, not as the stored timestamp
// (Overwatch, 17:28 on #1542; found by the gym-time lane L3).
test("a saved decision's time is printed in gym time, not raw", async () => {
  installFetch({
    decisions: () => jsonResponse({
      decisions: [{
        decision_id: 'dec-1',
        athlete_id: 'ath-1',
        recommendation_id: null,
        decision_text: 'Cleared for pad work.',
        expected_outcome: 'Holds form for three rounds.',
        decided_by_account_id: 'acct-1',
        decided_by_role: 'coach',
        status: 'active',
        // 15:15 UTC on Oct 12 is 11:15 AM in the gym.
        decided_at: '2026-10-12T15:15:31.004Z',
      }],
    }),
  });
  await selectAthlete();

  const line = await screen.findByText(/^By coach at /);
  expect(line.textContent).toMatch(/11:15\sAM/);
  expect(line.textContent).not.toContain('2026-10-12T15:15:31.004Z');
});

// #1474 item 5: a coach who follows a pain report's "Record what you did"
// arrives with that athlete already chosen. The athlete is handed over in page
// memory, never the address (Overwatch, #1474 Q2 = C), and is selected only if
// the roster -- the server's answer to whom this coach may reach -- lists them.
describe('arriving from "Record what you did"', () => {
  const EMPTY_STATE = 'Select an athlete to review their decision loop.';
  const shadowReads = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('/api/pilot/shadow/'));
  const rosterRead = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/pilot/athletes/list'));

  afterEach(() => {
    takeArrivalAthlete();
  });

  test('the athlete handed over is selected when the roster lists them, and their records are read', async () => {
    const fetchMock = installFetch();
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await screen.findByText('Behavior & Habit Note');
    expect(athletePicker().value).toBe('ath-1');
    expect(screen.queryByText(EMPTY_STATE)).toBeNull();
    await waitFor(() => {
      expect(shadowReads(fetchMock).some((url) => url.includes('medical-status?athleteId=ath-1'))).toBe(true);
    });
  });

  test('an athlete the roster does not list: nobody is chosen and nothing is read for anyone', async () => {
    const fetchMock = installFetch();
    handOffArrivalAthlete('ath-not-yours');
    render(<DecisionLoopReviewPage />);

    await waitFor(() => expect(rosterRead(fetchMock)).toBe(true));
    await screen.findByRole('option', { name: 'Jordan T.' });
    expect(athletePicker().value).toBe('');
    expect(screen.getByText(EMPTY_STATE)).toBeInTheDocument();
    expect(shadowReads(fetchMock)).toEqual([]);
  });

  test('a roster that would not load: nobody is chosen', async () => {
    const base = installFetch();
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => (
      String(url).includes('/api/pilot/athletes/list') ? jsonResponse({ error: 'boom' }, false) : base(url, init)
    ));
    global.fetch = fetchMock as unknown as typeof fetch;
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await waitFor(() => expect(rosterRead(fetchMock)).toBe(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(athletePicker().value).toBe('');
    expect(screen.getByText(EMPTY_STATE)).toBeInTheDocument();
    expect(shadowReads(fetchMock)).toEqual([]);
  });

  test('the hand-off is taken once: the next visit opens on nobody', async () => {
    installFetch();
    handOffArrivalAthlete('ath-1');
    const first = render(<DecisionLoopReviewPage />);
    await screen.findByText('Behavior & Habit Note');
    first.unmount();

    const fetchMock = installFetch();
    render(<DecisionLoopReviewPage />);
    await screen.findByRole('option', { name: 'Jordan T.' });
    expect(athletePicker().value).toBe('');
    expect(shadowReads(fetchMock)).toEqual([]);
  });

  test('a roster that would not load says so and offers another try; the try that answers fills the picker', async () => {
    const base = installFetch();
    let rosterUp = false;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => (
      String(url).includes('/api/pilot/athletes/list') && !rosterUp ? jsonResponse({ error: 'boom' }, false) : base(url, init)
    ));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<DecisionLoopReviewPage />);

    expect(await screen.findByText("Couldn't load your athletes.")).toBeInTheDocument();
    expect(athletePicker().options).toHaveLength(1);

    rosterUp = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByRole('option', { name: 'Jordan T.' });
    expect(screen.queryByText("Couldn't load your athletes.")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('while the roster is read the page says so and the picker waits; the answer replaces the line', async () => {
    const base = installFetch();
    let releaseRoster: () => void = () => undefined;
    const rosterHeld = new Promise<void>((resolve) => {
      releaseRoster = resolve;
    });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) await rosterHeld;
      return base(url, init);
    }) as unknown as typeof fetch;
    render(<DecisionLoopReviewPage />);

    expect(screen.getByText('Loading your athletes…')).toBeInTheDocument();
    expect(athletePicker()).toBeDisabled();
    expect(screen.queryByText("Couldn't load your athletes.")).toBeNull();

    await act(async () => {
      releaseRoster();
      await rosterHeld;
    });
    await screen.findByRole('option', { name: 'Jordan T.' });
    expect(screen.queryByText('Loading your athletes…')).toBeNull();
    expect(athletePicker()).not.toBeDisabled();
  });

  test('a roster read that never answers ends in "Couldn\'t load your athletes." and Check again, not an endless wait', async () => {
    jest.useFakeTimers();
    try {
      const base = installFetch();
      let rosterUp = false;
      global.fetch = jest.fn((url: string, init?: RequestInit) => (
        String(url).includes('/api/pilot/athletes/list') && !rosterUp
          ? new Promise<Response>(() => undefined) // a dropped connection: never settles, ignores the abort
          : base(url, init)
      )) as unknown as typeof fetch;
      render(<DecisionLoopReviewPage />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText('Loading your athletes…')).toBeInTheDocument();

      await act(async () => {
        jest.advanceTimersByTime(14_000);
      });
      expect(screen.queryByText("Couldn't load your athletes.")).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(1_001);
      });
      expect(screen.getByText("Couldn't load your athletes.")).toBeInTheDocument();
      expect(screen.queryByText('Loading your athletes…')).toBeNull();

      rosterUp = true;
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      expect(screen.getByRole('option', { name: 'Jordan T.' })).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load your athletes.")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a roster that answered says nothing about loading', async () => {
    installFetch();
    render(<DecisionLoopReviewPage />);
    await rosterLoaded();
    expect(screen.queryByText("Couldn't load your athletes.")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('arriving while the roster would not load: "Check again" that loads it opens on the athlete', async () => {
    const base = installFetch();
    let rosterUp = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => (
      String(url).includes('/api/pilot/athletes/list') && !rosterUp ? jsonResponse({ error: 'boom' }, false) : base(url, init)
    )) as unknown as typeof fetch;
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await screen.findByText("Couldn't load your athletes.");
    expect(athletePicker().value).toBe('');

    rosterUp = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Behavior & Habit Note');
    expect(athletePicker().value).toBe('ath-1');
  });

  test('an athlete with no name on file is "Unnamed athlete" in the picker, never their id', async () => {
    const base = installFetch();
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => (
      String(url).includes('/api/pilot/athletes/list')
        ? jsonResponse({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan T.' }, { athlete_id: 'ath-nameless', full_name: '  ' }, { athlete_id: 'ath-none' }] })
        : base(url, init)
    )) as unknown as typeof fetch;
    render(<DecisionLoopReviewPage />);

    const picker = await rosterLoaded();
    const labels = Array.from(picker.options).map((option) => option.textContent);
    expect(labels).toEqual(['Select an athlete…', 'Jordan T.', 'Unnamed athlete', 'Unnamed athlete']);
    expect(document.body.textContent).not.toContain('ath-nameless');
    expect(document.body.textContent).not.toContain('ath-none');
    expect(screen.queryByText('Or enter an athlete ID directly')).toBeNull();
  });
});

// Lane AS-5, CS-03: the Clearance Board's "Post to the Family's Page" link
// opens this page on its athlete at that section. The address carries the
// section's name, never the athlete.
describe('arriving from "Post to the Family\'s Page"', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;

  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };
  });

  afterEach(() => {
    takeArrivalAthlete();
    Element.prototype.scrollIntoView = original;
    window.history.replaceState(null, '', '/');
  });

  test('the arriving athlete is chosen and the page scrolls to the post, once', async () => {
    installFetch();
    window.history.replaceState(null, '', '/coach/decision-loop#post-to-family');
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await screen.findByText('Behavior & Habit Note');
    expect(athletePicker().value).toBe('ath-1');
    await waitFor(() => expect(scrolled).toHaveLength(1));
    expect(scrolled[0].id).toBe('post-to-family');
    expect(within(scrolled[0] as HTMLElement).getByRole('heading', { name: "Post to the Family's Page" })).toBeInTheDocument();
  });

  test('the scroll waits until the athlete\'s records are read, so the lists above it are in place', async () => {
    const base = installFetch();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/shadow/recommendations?')) await held;
      return base(url, init);
    }) as unknown as typeof fetch;
    window.history.replaceState(null, '', '/coach/decision-loop#post-to-family');
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await waitFor(() => expect(athletePicker().value).toBe('ath-1'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrolled).toEqual([]);

    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(scrolled).toHaveLength(1));
    expect(scrolled[0].id).toBe('post-to-family');
  });

  test('a pick made before the arriving athlete\'s records are read drops the scroll', async () => {
    const base = installFetch();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/shadow/recommendations?athleteId=ath-1')) await held;
      return base(url, init);
    }) as unknown as typeof fetch;
    window.history.replaceState(null, '', '/coach/decision-loop#post-to-family');
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);
    await waitFor(() => expect(athletePicker().value).toBe('ath-1'));

    fireEvent.change(athletePicker(), { target: { value: 'ath-2' } });
    // Wait for ath-2's records to be read: the line below shows only once
    // they are, which is when a scroll left pending would fire.
    await screen.findByText('No medical administrative status recorded yet.');
    await act(async () => {
      await Promise.resolve();
    });
    expect(athletePicker().value).toBe('ath-2');
    expect(scrolled).toEqual([]);

    await act(async () => {
      release();
      await held;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrolled).toEqual([]);
  });

  test('a later pick of another athlete does not scroll again', async () => {
    installFetch();
    window.history.replaceState(null, '', '/coach/decision-loop#post-to-family');
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);
    await screen.findByText('Behavior & Habit Note');
    await waitFor(() => expect(scrolled).toHaveLength(1));

    const other = Array.from(athletePicker().options).find((option) => option.value && option.value !== 'ath-1');
    expect(other).toBeDefined();
    fireEvent.change(athletePicker(), { target: { value: other!.value } });
    await waitFor(() => expect(athletePicker().value).toBe(other!.value));
    fireEvent.change(athletePicker(), { target: { value: 'ath-1' } });
    await waitFor(() => expect(athletePicker().value).toBe('ath-1'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrolled).toHaveLength(1);
  });

  test('an arrival without the section in the address does not scroll', async () => {
    installFetch();
    handOffArrivalAthlete('ath-1');
    render(<DecisionLoopReviewPage />);

    await screen.findByText('Behavior & Habit Note');
    expect(athletePicker().value).toBe('ath-1');
    expect(scrolled).toEqual([]);
  });

  test('the section in the address with no athlete handed over: nobody is chosen, nothing scrolls', async () => {
    installFetch();
    window.history.replaceState(null, '', '/coach/decision-loop#post-to-family');
    render(<DecisionLoopReviewPage />);

    await screen.findByRole('option', { name: 'Jordan T.' });
    expect(athletePicker().value).toBe('');
    expect(scrolled).toEqual([]);
  });
});

// F-072: what the coach reads on this page is the gym's day and time in words,
// never a stored instant in computer form or the account id of who set it.
// Each instant below is late in the gym's evening, so a UTC day is the wrong day.
describe('dates and people read as the gym reads them (F-072)', () => {
  function installDatedFetch() {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const key = String(url);
      if (init?.method === 'POST') return acknowledge(key, init);
      if (key.includes('/api/pilot/athletes/list')) {
        return jsonResponse({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan T.' }] });
      }
      if (key.includes('/medical-status')) {
        return jsonResponse({
          status: {
            status_id: 'st-1',
            athlete_id: 'ath-1',
            status: 'cleared',
            restriction_flags: {},
            source_reference: null,
            set_by_account_id: 'acct-hidden-7731',
            set_by_role: 'organization_admin',
            effective_at: '2026-10-12T02:52:00.000Z',
            created_at: '2026-10-12T02:52:00.000Z',
          },
          effectiveStatus: 'cleared',
        });
      }
      if (key.includes('/recommendations')) {
        return jsonResponse({
          recommendations: [{
            recommendation_id: 'rec-1',
            athlete_id: 'ath-1',
            recommendation_text: 'Easy skipping only.',
            expected_outcome: 'Calf settles.',
            status: 'provisional',
            created_by_account_id: 'acct-1',
            created_at: '2026-10-11T12:00:00.000Z',
            // Postgres text form, as the route sends it.
            expires_at: '2026-10-21 03:15:00+00',
            decided_by_account_id: null,
            decided_at: null,
          }],
        });
      }
      if (key.includes('/decisions')) {
        return jsonResponse({
          decisions: [{
            decision_id: 'dec-1',
            athlete_id: 'ath-1',
            recommendation_id: null,
            decision_text: 'Easy skipping only today.',
            expected_outcome: 'Recheck next session.',
            decided_by_account_id: 'acct-hidden-7731',
            decided_by_role: 'organization_admin',
            status: 'active',
            decided_at: '2026-10-12T02:52:00.000Z',
          }],
        });
      }
      if (key.includes('/near-misses')) {
        return jsonResponse({
          nearMisses: [{
            near_miss_id: 'nm-1',
            athlete_id: 'ath-1',
            decision_id: null,
            description: 'Calf tightness.',
            severity: 'moderate',
            detected_by: 'human',
            metadata: { trigger: 'athlete_pain_report', severity_1_10: 2 },
            created_at: '2026-10-11T23:45:05.044Z',
          }],
        });
      }
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  test('the medical status line names the role and the gym time, not the account id or the ISO instant', async () => {
    installDatedFetch();
    await selectAthlete();

    expect(await screen.findByText('Set by organization admin, Oct 11, 2026, 10:52 PM')).toBeTruthy();
    // The decision row names the role in words too, never "organization_admin".
    expect(screen.getByText('By organization admin at Oct 11, 2026, 10:52 PM')).toBeTruthy();
    expect(document.body.textContent).not.toContain('organization_admin');
    expect(document.body.textContent).not.toContain('acct-hidden-7731');
    expect(document.body.textContent).not.toContain('2026-10-12T02:52');
  });

  test('a recommendation expiry and a pain report are dated by the gym', async () => {
    installDatedFetch();
    await selectAthlete();

    expect(await screen.findByText('expires Oct 20, 2026, 11:15 PM')).toBeTruthy();
    expect(screen.getByText(/Pain report 2\/10 · Oct 11, 2026, 7:45 PM/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('2026-10-21 03:15');
    expect(document.body.textContent).not.toContain('2026-10-11T23:45');
  });

  test("the family post's due date is said in words", async () => {
    installFetch();
    await selectAthlete();

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Medical form is due.' } });
    fireEvent.change(screen.getByLabelText('Due by (optional)'), { target: { value: '2026-10-16' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post to Family' }));

    expect(await screen.findByText("Posted to the family's page, due October 16, 2026.")).toBeTruthy();
  });
});

// ADULTWORDS-1 (walk 20 "New 3"; OD-2026-10-07-008: the guardian link goes dormant at 18, so a post to an
// adult's family page reaches no guardian). The post-to-family form is not offered for an adult athlete; the
// read-only family panels stay. A missing or unreadable dob counts as a minor (OD-2026-10-04-010).
describe('Post to the Family and an adult athlete (ADULTWORDS-1)', () => {
  const todayIso = gymDayIso(new Date()) as string;
  const [yearNow, monthDay] = [Number(todayIso.slice(0, 4)), todayIso.slice(5)];
  const tomorrow = new Date(`${todayIso}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowMonthDay = tomorrow.toISOString().slice(5, 10);
  // The year comes from tomorrow's date, so 31 December still reads a minor.
  const tomorrowYear = Number(tomorrow.toISOString().slice(0, 4));

  function installWithDob(row: Record<string, unknown>) {
    const fetchMock = installFetch();
    const inner = global.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) {
        return jsonResponse({ items: TEST_ROSTER.map((a) => (a.athlete_id === 'ath-1' ? { ...a, ...row } : a)) });
      }
      return inner(url, init);
    }) as unknown as typeof fetch;
    return fetchMock;
  }

  test.each([
    ['adult (30 years old)', { dob: `${yearNow - 30}-06-15` }],
    ['turns 18 today', { dob: `${yearNow - 18}-${monthDay}` }],
  ])('an adult athlete (%s) gets no post form, no Post to Family button and no post call; the read-only panels stay', async (_n, row) => {
    const fetchMock = installWithDob(row);
    await selectAthlete();
    expect(screen.queryByRole('button', { name: 'Post to Family' })).toBeNull();
    expect(screen.queryByLabelText('Message')).toBeNull();
    expect(screen.queryByLabelText('Due by (optional)')).toBeNull();
    expect(screen.getByRole('heading', { name: "Post to the Family's Page" })).toBeTruthy();
    expect(screen.getByLabelText('Message to the athlete')).toBeTruthy();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/pilot/intake/domain-upsert'))).toBe(false);
  });

  test.each([
    ['a minor (12 years old)', { dob: `${yearNow - 12}-06-15` }],
    ['turns 18 tomorrow', { dob: `${tomorrowYear - 18}-${tomorrowMonthDay}` }],
    ['an unknown age (no dob)', {}],
    ['an unknown age (null dob)', { dob: null }],
    ['an unknown age (unreadable dob)', { dob: 'not a date' }],
  ])('%s keeps the post form', async (_n, row) => {
    installWithDob(row);
    await selectAthlete();
    expect(screen.getByRole('button', { name: 'Post to Family' })).toBeTruthy();
    expect(screen.getByLabelText('Message')).toBeTruthy();
  });

  test('moving from an adult to a minor in the picker brings the form back', async () => {
    installWithDob({ dob: `${yearNow - 30}-06-15` });
    await selectAthlete();
    expect(screen.queryByRole('button', { name: 'Post to Family' })).toBeNull();
    fireEvent.change(athletePicker(), { target: { value: 'ath-2' } });
    expect(await screen.findByRole('button', { name: 'Post to Family' })).toBeTruthy();
  });
});

// ADULTWORDS-2 (21I-F1, 21I-F2; OD-2026-10-07-008): for an adult athlete the add-goal form and the thread reply
// box are not offered; goals and thread posts stay readable. A minor or an unknown age keeps both.
describe('Family goals and threads and an adult athlete (ADULTWORDS-2)', () => {
  const todayIso = gymDayIso(new Date()) as string;
  const [yearNow, monthDay] = [Number(todayIso.slice(0, 4)), todayIso.slice(5)];
  const tomorrow = new Date(`${todayIso}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowMonthDay = tomorrow.toISOString().slice(5, 10);
  // 18 on the day after today: the year comes from tomorrow's date, so 31 December still reads a minor.
  const tomorrowYear = Number(tomorrow.toISOString().slice(0, 4));
  const thread = {
    thread_id: 't1', athlete_id: 'ath-1', created_at: '2026-11-25T03:00:00.000Z', guardian_name: 'First Guardian',
    posts: [{ post_id: 'p1', from: 'guardian', staff_name: null, text: 'Is practice on Saturday?', created_at: '2026-11-25T03:00:00.000Z', new_to_me: false }],
  };
  const goal = { goal_id: 'g1', title: 'Lights out by nine', support_action: 'Phone at 8:30.', target_date: null, state: 'active', completed_at: null, set_by: 'A guardian', mine_to_change: false };

  function installWithDob(row: Record<string, unknown>) {
    installFetch({
      familyGoals: () => jsonResponse({ items: [goal] }),
      familyThreads: () => jsonResponse({ ok: true, items: [thread] }),
    });
    const inner = global.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) {
        return jsonResponse({ items: TEST_ROSTER.map((a) => (a.athlete_id === 'ath-1' ? { ...a, ...row } : a)) });
      }
      return inner(url, init);
    }) as unknown as typeof fetch;
  }

  test.each([
    ['adult (30 years old)', { dob: `${yearNow - 30}-06-15` }],
    ['turns 18 today', { dob: `${yearNow - 18}-${monthDay}` }],
  ])('an adult athlete (%s) gets no add-goal form and no reply box; goals and posts stay', async (_n, row) => {
    installWithDob(row);
    await selectAthlete();
    expect(await screen.findByText('Lights out by nine')).toBeTruthy();
    expect(await screen.findByText('Is practice on Saturday?')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Add a goal for the family' })).toBeNull();
    expect(screen.queryByLabelText('Reply to First Guardian')).toBeNull();
  });

  test.each([
    ['a minor (12 years old)', { dob: `${yearNow - 12}-06-15` }],
    ['turns 18 tomorrow', { dob: `${tomorrowYear - 18}-${tomorrowMonthDay}` }],
    ['an unknown age (no dob)', {}],
    ['an unknown age (null dob)', { dob: null }],
    ['an unknown age (unreadable dob)', { dob: 'not a date' }],
  ])('%s keeps the add-goal form and the reply box', async (_n, row) => {
    installWithDob(row);
    await selectAthlete();
    expect(await screen.findByRole('form', { name: 'Add a goal for the family' })).toBeTruthy();
    expect(await screen.findByLabelText('Reply to First Guardian')).toBeTruthy();
  });
});
