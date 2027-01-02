/**
 * @jest-environment jsdom
 */

// The attempt log. What these pin: recording posts the raw facts (target,
// achieved) and NEVER a client-computed verdict; a missed attempt renders
// with its miss badge, not hidden; an empty target posts null (a
// measurement); and the page frames misses as the point.

import { act, fireEvent, render, screen } from '@testing-library/react';

import AttemptLogPage from './page';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// The page reads the current normalized role from the authoritative session
// store (the same getRoleSessionSnapshot/subscribeRoleSession pair the admin
// pages use) to decide whether the review mutation controls are the current
// actor's capability. getSnapshot must return a stable reference across
// renders, so the mock caches the snapshot and rebuilds it only when the test
// changes the role.
let mockedSnapshot: { role: string } | null = { role: 'coach' };
function setMockedRole(role: string | null) {
  mockedSnapshot = role ? { role } : null;
}
jest.mock('@/components/roleSession', () => ({
  getRoleSessionSnapshot: () => mockedSnapshot,
  subscribeRoleSession: () => () => {},
}));

beforeEach(() => {
  setMockedRole('coach');
});

const MISSED_ATTEMPT = {
  attempt_id: 'att-1',
  athlete_name: 'Jordan P.',
  context_type: 'open_sparring',
  metric_kind: 'time_seconds',
  direction: 'at_most',
  target_value: '90',
  achieved_value: '92',
  made: false,
  note: 'gassed at 300m',
  attempted_at: '2026-08-15T22:00:00.000Z',
};

function mockFetch(capture: { posts: unknown[] }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/training-attempts') && init?.method === 'POST') {
      capture.posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (url.includes('/training-attempts')) {
      return { ok: true, json: async () => ({ items: [MISSED_ATTEMPT] }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('a missed attempt renders with its miss badge and note -- failures are shown, not smoothed', async () => {
  global.fetch = mockFetch({ posts: [] });

  await act(async () => {
    render(<AttemptLogPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });

  expect(await screen.findByText('missed')).toBeTruthy();
  expect(screen.getByText(/92s \/ target 90s/)).toBeTruthy();
  expect(screen.getByText('gassed at 300m')).toBeTruthy();
  expect(screen.getByText(/the misses are the point/i)).toBeTruthy();
});

test('recording posts raw facts only; an empty target posts null (a measurement)', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<AttemptLogPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '12' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record attempt' }));
  });

  expect(capture.posts).toHaveLength(1);
  const posted = capture.posts[0] as Record<string, unknown>;
  expect(posted).toMatchObject({ athlete_id: 'ath-1', metric_kind: 'reps', target_value: null, achieved_value: 12 });
  // The verdict is the server's to compute.
  expect(posted).not.toHaveProperty('made');
  expect(mockSounds).toEqual(['stamp']);
});

test('a sparring-context miss posts its context and renders it -- where it failed is part of the fact', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<AttemptLogPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'sparring_drills' } });
    fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '3' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record attempt' }));
  });

  expect(capture.posts).toHaveLength(1);
  expect(capture.posts[0]).toMatchObject({ context_type: 'sparring_drills' });
  // The listed miss shows where it happened.
  expect(screen.getByText(/open sparring/)).toBeTruthy();
});

test('a non-numeric achieved never leaves the page', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<AttemptLogPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record attempt' }));
  });

  expect(capture.posts).toHaveLength(0);
  expect(screen.getByText(/Achieved must be a non-negative number/)).toBeTruthy();
});

// BASE-06 coach review. What these pin: confirm posts a review and never a
// verdict; a correction posts the corrected numbers and its reason, never a
// verdict; a dispute needs a reason before it will post; and a reviewed
// attempt shows the coach's disposition BESIDE the athlete's source numbers,
// never over them.

const REVIEWED_ATTEMPT = {
  attempt_id: 'att-2',
  athlete_name: 'Jordan P.',
  context_type: 'assessment',
  metric_kind: 'reps',
  direction: 'at_least',
  target_value: '10',
  achieved_value: '8',
  made: false,
  note: '',
  attempted_at: '2026-08-15T22:00:00.000Z',
  recorded_by_role: 'athlete',
  review_state: 'corrected',
  corrected_target_value: '10',
  corrected_achieved_value: '10',
  corrected_made: true,
  review_reason: 'miscount confirmed on film',
};

function mockReviewFetch(capture: { reviews: Array<Record<string, unknown>> }, listItem: Record<string, unknown>) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/training-attempts/review') && init?.method === 'POST') {
      capture.reviews.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (url.includes('/training-attempts/review')) {
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }
    if (url.includes('/training-attempts')) {
      return { ok: true, json: async () => ({ items: [listItem] }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

async function pickAthlete() {
  await act(async () => { render(<AttemptLogPage />); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });
  await screen.findByText('missed');
}

// The athlete saw this attempt saved at October 11, 11:39 PM. The row printed
// the first ten characters of the ISO text, which is the UTC day: 2026-10-12.
test('the attempt row shows the gym day and time the athlete saw, not the UTC date', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, {
    ...MISSED_ATTEMPT,
    review_state: null,
    attempted_at: '2026-10-12T03:39:53.000Z',
  });

  await pickAthlete();

  expect(screen.getByText(/Oct 11, 2026, 11:39 PM/)).toBeTruthy();
  expect(screen.queryByText(/2026-10-12/)).toBeNull();
});

test('the review history shows the gym day and time a review was written, not the UTC date', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  const base = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/training-attempts/review') && !init?.method) {
      return {
        ok: true,
        json: async () => ({
          items: [{
            review_id: 'rv-1',
            review_state: 'confirmed',
            corrected_target_value: null,
            corrected_achieved_value: null,
            corrected_made: null,
            reason: '',
            reviewed_at: '2026-10-12T03:45:00.000Z',
          }],
        }),
      } as Response;
    }
    return base(input, init);
  }) as unknown as typeof fetch;

  await pickAthlete();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'History' })); });

  expect(await screen.findByText(/Oct 11, 2026, 11:45 PM · confirmed/)).toBeTruthy();
  expect(screen.queryByText(/2026-10-12/)).toBeNull();
});

test('confirming an attempt posts a confirmed review and no verdict', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await pickAthlete();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  });

  expect(capture.reviews).toHaveLength(1);
  expect(capture.reviews[0]).toMatchObject({ attempt_id: 'att-1', review_state: 'confirmed' });
  expect(capture.reviews[0]).not.toHaveProperty('corrected_made');
  expect(capture.reviews[0]).not.toHaveProperty('made');
});

test('a correction posts corrected numbers and a reason, never a verdict', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await pickAthlete();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Correct' })); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Corrected achieved'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Corrected target (optional)'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'miscount confirmed on film' } });
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save correction' })); });

  expect(capture.reviews).toHaveLength(1);
  expect(capture.reviews[0]).toMatchObject({
    attempt_id: 'att-1',
    review_state: 'corrected',
    corrected_achieved_value: 10,
    corrected_target_value: 10,
    reason: 'miscount confirmed on film',
  });
  expect(capture.reviews[0]).not.toHaveProperty('corrected_made');
});

// BASE06-D003 / P2-B: a nonempty corrected target must parse to a finite
// positive number before the correction posts; a nonnumeric value must NOT
// silently serialize to null. Blank stays a valid target-less measurement.
async function openCorrect() {
  await pickAthlete();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Correct' })); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Corrected achieved'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'miscount confirmed on film' } });
  });
}

test('a nonnumeric corrected target is rejected client-side and no review posts', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await openCorrect();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Corrected target (optional)'), { target: { value: 'abc' } });
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save correction' })); });

  expect(capture.reviews).toHaveLength(0);
  expect(screen.getByText(/must be a number above 0/i)).toBeTruthy();
});

test('a non-positive corrected target is rejected client-side and no review posts', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await openCorrect();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Corrected target (optional)'), { target: { value: '0' } });
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save correction' })); });

  expect(capture.reviews).toHaveLength(0);
});

test('a blank corrected target posts as a target-less measurement (null)', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await openCorrect();
  // target left blank
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save correction' })); });

  expect(capture.reviews).toHaveLength(1);
  expect(capture.reviews[0]).toMatchObject({ review_state: 'corrected', corrected_target_value: null, corrected_achieved_value: 10 });
});

test('a valid positive corrected target posts unchanged as a number', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await openCorrect();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Corrected target (optional)'), { target: { value: '12' } });
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save correction' })); });

  expect(capture.reviews).toHaveLength(1);
  expect(capture.reviews[0]).toMatchObject({ corrected_target_value: 12, corrected_achieved_value: 10 });
});

test('a dispute will not post without a reason', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await pickAthlete();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dispute' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save dispute' })); });

  expect(capture.reviews).toHaveLength(0);
  expect(screen.getByText(/a reason of at least 10 characters/i)).toBeTruthy();
});

test('a corrected attempt shows the coach correction beside the athlete source, not over it', async () => {
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, REVIEWED_ATTEMPT);

  await act(async () => { render(<AttemptLogPage />); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });

  // Athlete source is still shown as recorded (8, missed) ...
  expect(await screen.findByText('missed')).toBeTruthy();
  expect(screen.getByText(/8 reps \/ target 10 reps/)).toBeTruthy();
  // LC-17: the unit is said once, not "10reps reps".
  expect(document.body.textContent).not.toMatch(/reps reps/);
  // ...and the kind line does not open with it either ("10repsreps").
  expect(screen.queryByText(/^reps · /)).toBeNull();
  expect(screen.getByText(/^assessment · /)).toBeTruthy();
  // ... and the coach correction is shown beside it (10, made).
  expect(screen.getByText(/Coach correction:/)).toBeTruthy();
  expect(screen.getByText(/miscount confirmed on film/)).toBeTruthy();
  expect(screen.getByText(/Recorded by athlete/)).toBeTruthy();
});

// BASE06-D001: only an actor BASE-06 authorizes to mutate reviews (coach) may
// see the confirm/correct/dispute controls. An admin retains read-only page
// access -- source attempts and review state stay visible -- but the mutation
// controls are not offered, matching the server's coach-only route.
test('an admin sees the attempt and its review state but no review mutation controls', async () => {
  setMockedRole('admin');
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, REVIEWED_ATTEMPT);

  await act(async () => { render(<AttemptLogPage />); });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });

  // Read-only visibility is preserved: the source attempt and the coach review
  // both render for an admin.
  expect(await screen.findByText('missed')).toBeTruthy();
  expect(screen.getByText(/Coach correction:/)).toBeTruthy();
  // But the mutation controls are not this actor's capability.
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dispute' })).toBeNull();
});

test('a coach does see the review mutation controls', async () => {
  setMockedRole('coach');
  const capture = { reviews: [] as Array<Record<string, unknown>> };
  global.fetch = mockReviewFetch(capture, { ...MISSED_ATTEMPT, review_state: null });

  await pickAthlete();

  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Correct' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Dispute' })).toBeTruthy();
});

// Lane N3-01. The picker lists the whole gym; attempts are per athlete, and a
// coach is refused on an athlete who is not theirs (OD-2026-10-05-024 item 2).
// What these pin: the rows on screen always belong to the athlete picked -- a
// refused athlete shows nothing from the athlete before, and neither a review
// nor a record that finishes late can paint one athlete under another's name.
// And the record form sends a target only when it is a real one.

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Jordan P.' },
  { athlete_id: 'ath-2', full_name: 'Casey R.' },
];

const CASEY_ATTEMPT = {
  ...MISSED_ATTEMPT,
  attempt_id: 'att-9',
  athlete_name: 'Casey R.',
  note: 'held the pace',
  review_state: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const okJson = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

// Two athletes. `listFor` answers each athlete's list read; `post` answers
// every POST (record or review) and records what was sent.
function mockRosterFetch(options: {
  listFor: (athleteId: string) => Response | Promise<Response>;
  post?: () => Response | Promise<Response>;
  posts?: Array<Record<string, unknown>>;
}) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/athletes/list')) return okJson({ items: ROSTER });
    if (init?.method === 'POST') {
      options.posts?.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return options.post ? options.post() : okJson({ item: {} });
    }
    if (url.includes('/training-attempts/review')) return okJson({ items: [] });
    return options.listFor(url.includes('athlete_id=ath-2') ? 'ath-2' : 'ath-1');
  }) as unknown as typeof fetch;
}

async function pick(athleteId: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: athleteId } });
  });
}

test('an athlete the server refuses shows nothing from the athlete before -- no rows, no review controls', async () => {
  global.fetch = mockRosterFetch({
    listFor: (athleteId) => (athleteId === 'ath-1'
      ? okJson({ items: [{ ...MISSED_ATTEMPT, review_state: null }] })
      : ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) }) as Response),
  });

  await act(async () => { render(<AttemptLogPage />); });
  await pick('ath-1');
  expect(await screen.findByText('gassed at 300m')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();

  await pick('ath-2');
  expect(await screen.findByText('Unable to load attempts.')).toBeTruthy();

  // Jordan's attempt is not Casey's, and must not sit under Casey's name.
  expect(screen.queryByText('gassed at 300m')).toBeNull();
  expect(screen.queryByText('missed')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dispute' })).toBeNull();
});

test('a review that finishes after the coach switches athlete never paints the old athlete under the new one', async () => {
  const review = deferred<Response>();
  global.fetch = mockRosterFetch({
    listFor: (athleteId) => okJson({
      items: [athleteId === 'ath-1' ? { ...MISSED_ATTEMPT, review_state: null } : CASEY_ATTEMPT],
    }),
    post: () => review.promise,
  });

  await act(async () => { render(<AttemptLogPage />); });
  await pick('ath-1');
  await screen.findByText('gassed at 300m');

  // Confirm Jordan's attempt; the answer is still on its way...
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
  // ...when the coach moves to Casey.
  await pick('ath-2');
  expect(await screen.findByText('held the pace')).toBeTruthy();

  // The review lands and reloads JORDAN's attempts. They belong to nobody on
  // screen now.
  await act(async () => { review.resolve(okJson({ item: {} })); });

  expect(screen.getByText('held the pace')).toBeTruthy();
  expect(screen.queryByText('gassed at 300m')).toBeNull();
});

test('a refusal for one athlete does not stay on screen once the coach picks nobody', async () => {
  global.fetch = mockRosterFetch({
    listFor: () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) }) as Response,
  });

  await act(async () => { render(<AttemptLogPage />); });
  await pick('ath-2');
  expect(await screen.findByText('Unable to load attempts.')).toBeTruthy();

  // Nobody picked: nothing was refused for nobody.
  await pick('');
  expect(screen.queryByText('Unable to load attempts.')).toBeNull();
});

test('the athlete picker is held while a record is in flight', async () => {
  const record = deferred<Response>();
  global.fetch = mockRosterFetch({
    listFor: () => okJson({ items: [{ ...MISSED_ATTEMPT, review_state: null }] }),
    post: () => record.promise,
  });

  await act(async () => { render(<AttemptLogPage />); });
  await pick('ath-1');
  await screen.findByText('gassed at 300m');
  const picker = screen.getByLabelText('Athlete') as HTMLSelectElement;
  expect(picker.disabled).toBe(false);

  await act(async () => { fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '12' } }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
  expect(picker.disabled).toBe(true);

  await act(async () => { record.resolve(okJson({ item: {} })); });
  expect(picker.disabled).toBe(false);
});

describe('the record form sends a target only when it is a real one', () => {
  async function recordWithTarget(target: string): Promise<Array<Record<string, unknown>>> {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = mockRosterFetch({ listFor: () => okJson({ items: [] }), posts });

    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Target/), { target: { value: target } });
      fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '12' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
    return posts;
  }

  // "1O" is the letter O. Sent as a number it is NaN, which JSON turns into
  // null: the attempt would be stored as a measurement with no verdict.
  test.each(['1O', 'abc', '0', '-5'])('a target of "%s" never leaves the page', async (target) => {
    const posts = await recordWithTarget(target);

    expect(posts).toHaveLength(0);
    expect(screen.getByText('Target must be a number above 0, or leave it blank for a measurement.')).toBeTruthy();
  });

  test('a real target posts as that number', async () => {
    const posts = await recordWithTarget('10');

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ athlete_id: 'ath-1', target_value: 10, achieved_value: 12 });
    expect(posts[0]).not.toHaveProperty('made');
  });
});

// FAIL-1b (CAP-G-002): partly done. The staff roles the route lets mark
// (OVERWATCH on #2495, Q1 B) are offered the choice; the attempt is posted with
// its raw facts and the two parts, never a verdict; a marked attempt reads
// "partly done" in place of made/missed, with what held and what did not.
describe('partly done', () => {
  const PARTLY_DONE_ATTEMPT = {
    ...MISSED_ATTEMPT,
    attempt_id: 'att-partly',
    made: true,
    note: '',
    partial_held: 'Feet held the whole round',
    partial_did_not_hold: 'Right hand dropped late',
  };

  async function openForm(): Promise<Array<Record<string, unknown>>> {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = mockRosterFetch({ listFor: () => okJson({ items: [] }), posts });
    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Target/), { target: { value: '10' } });
      fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '12' } });
    });
    return posts;
  }

  test('a marked attempt reads partly done with both parts; an unmarked one beside it still reads missed', async () => {
    global.fetch = mockRosterFetch({
      listFor: () => okJson({ items: [PARTLY_DONE_ATTEMPT, { ...MISSED_ATTEMPT, review_state: null }] }),
    });
    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');

    expect(await screen.findByText('partly done')).toBeTruthy();
    expect(screen.getByText('Held: Feet held the whole round · Did not hold: Right hand dropped late')).toBeTruthy();
    // Its made (true) is not shown as a clean make; the unmarked row keeps its miss.
    expect(screen.queryByText('made')).toBeNull();
    expect(screen.getByText('missed')).toBeTruthy();
    expect(screen.getAllByText(/92s \/ target 90s/)).toHaveLength(2);
  });

  test('left off, the attempt posts exactly as before, with no partial field', async () => {
    const posts = await openForm();
    expect(screen.getByRole('button', { name: 'Partly done' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByLabelText('What held')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toHaveProperty('partial');
    expect(posts[0]).not.toHaveProperty('made');
  });

  test('chosen, it posts the raw facts and both parts, trimmed, and never a verdict', async () => {
    const posts = await openForm();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Partly done' })); });
    expect(screen.getByRole('button', { name: 'Partly done' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('What held'), { target: { value: '  Feet held  ' } });
      fireEvent.change(screen.getByLabelText('What did not hold'), { target: { value: 'Right hand dropped' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      athlete_id: 'ath-1', target_value: 10, achieved_value: 12,
      partial: { held: 'Feet held', did_not_hold: 'Right hand dropped' },
    });
    expect(posts[0]).not.toHaveProperty('made');
    // The form is cleared for the next attempt, the choice included.
    expect(screen.getByRole('button', { name: 'Partly done' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('chosen with a part left blank, nothing leaves the page', async () => {
    const posts = await openForm();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Partly done' })); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('What held'), { target: { value: 'Feet held' } });
      fireEvent.change(screen.getByLabelText('What did not hold'), { target: { value: '   ' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(posts).toHaveLength(0);
    expect(screen.getByText('A partly-done attempt needs what held and what did not hold.')).toBeTruthy();
  });

  // Client role names: an organization_admin's session reads 'admin'
  // (mapPilotRoleToClubRole), so 'admin' covers both staff admin roles.
  test.each(['coach', 'admin'])('%s is offered the choice', async (role) => {
    setMockedRole(role);
    await openForm();
    expect(screen.getByRole('button', { name: 'Partly done' })).toBeTruthy();
  });

  test.each([null, 'athlete', 'parent', 'platform_owner'])('%s is not offered the choice', async (role) => {
    setMockedRole(role);
    await openForm();
    expect(screen.queryByRole('button', { name: 'Partly done' })).toBeNull();
  });

  // Reviewer (readers' meaning), #2500: the rows as the server sends them --
  // both partial fields null when unmarked -- read exactly as before, on every
  // badge, with no "Held" line.
  test('unmarked rows with null partial fields keep their made, missed and measured badges', async () => {
    const unmarked = { partial_held: null, partial_did_not_hold: null };
    global.fetch = mockRosterFetch({
      listFor: () => okJson({ items: [
        { ...MISSED_ATTEMPT, ...unmarked, attempt_id: 'att-made', made: true, achieved_value: '88' },
        { ...MISSED_ATTEMPT, ...unmarked },
        { ...MISSED_ATTEMPT, ...unmarked, attempt_id: 'att-measured', made: null, target_value: null, achieved_value: '95' },
      ] }),
    });
    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');

    expect(await screen.findByText('made')).toBeTruthy();
    expect(screen.getByText('missed')).toBeTruthy();
    expect(screen.getByText('measured')).toBeTruthy();
    expect(screen.queryByText('partly done')).toBeNull();
    expect(screen.queryByText(/^Held: /)).toBeNull();
  });

  // Reviewer (readers' meaning), #2500: a coach review on a marked attempt is
  // shown beside it exactly as on any attempt -- the correction line still
  // gives the server's verdict on the corrected numbers -- while the badge says
  // partly done. Nothing here re-decides either.
  test('a marked attempt that was also corrected shows the mark and the correction, each as recorded', async () => {
    global.fetch = mockRosterFetch({
      listFor: () => okJson({ items: [{
        ...REVIEWED_ATTEMPT,
        partial_held: 'Feet held',
        partial_did_not_hold: 'Hands dropped',
      }] }),
    });
    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');

    expect(await screen.findByText('partly done')).toBeTruthy();
    expect(screen.queryByText('missed')).toBeNull();
    expect(screen.getByText('Held: Feet held · Did not hold: Hands dropped')).toBeTruthy();
    expect(screen.getByText(/8 reps \/ target 10 reps/)).toBeTruthy();
    expect(screen.getByText(/Coach correction: 10 reps \/ target 10 reps — made — miscount confirmed on film/)).toBeTruthy();
  });
});

// GAIN-1 (CAP-G-013): "After a miss: beyond the best recorded before it" sits on
// the page for the athlete on screen, from the rows the page loaded, and calls
// nothing the page did not already call.
test('the beyond-the-best section renders from the loaded rows and fetches nothing of its own', async () => {
  const fetchMock = mockFetch({ posts: [] }) as unknown as jest.Mock;
  global.fetch = fetchMock as unknown as typeof fetch;

  await act(async () => {
    render(<AttemptLogPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });

  expect(await screen.findByRole('heading', { name: 'After a miss: beyond the best recorded before it' })).toBeTruthy();
  const urls = fetchMock.mock.calls.map(([input]) => String(input));
  expect(urls.every((url) => url.includes('/athletes/list') || url.includes('/training-attempts?athlete_id=ath-1'))).toBe(true);
});

// WRONGREC-1 (14E-F1): what a coach typed for one athlete is never saved on
// the next. Switching athlete empties the values and the partly-done parts;
// the metric and context (the drill, not the athlete) stay, as after a save.
describe('WRONGREC-1 the record form belongs to one athlete', () => {
  test('WRONGREC-1 values typed for one athlete are not posted for the next', async () => {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = mockRosterFetch({ listFor: () => okJson({ items: [] }), posts });
    await act(async () => { render(<AttemptLogPage />); });
    await pick('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'time_seconds' } });
      fireEvent.change(screen.getByLabelText(/^Target/), { target: { value: '10' } });
      fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '12' } });
      fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'first athlete gassed' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Partly done' })); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('What held'), { target: { value: 'first athlete feet' } });
      fireEvent.change(screen.getByLabelText('What did not hold'), { target: { value: 'first athlete hands' } });
    });

    await pick('ath-2');

    expect((screen.getByLabelText('Metric') as HTMLSelectElement).value).toBe('time_seconds');
    expect((screen.getByLabelText(/^Target/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Achieved') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/^Note/) as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Partly done' }).getAttribute('aria-pressed')).toBe('false');

    // Pressing Record now sends nothing of the first athlete's.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
    expect(posts).toHaveLength(0);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '7' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ athlete_id: 'ath-2', metric_kind: 'time_seconds', target_value: null, achieved_value: 7, note: '' });
    expect(posts[0]).not.toHaveProperty('partial');
  });

  test('WRONGREC-1 values typed before the first athlete is picked are kept for that athlete', async () => {
    global.fetch = mockRosterFetch({ listFor: () => okJson({ items: [] }) });
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Achieved'), { target: { value: '12' } });
    });
    await pick('ath-1');
    expect((screen.getByLabelText('Achieved') as HTMLInputElement).value).toBe('12');
  });
});

// CAPS-1: every attempt can be reached, the list shows the athlete's new
// attempts after a return, and a roster that could not be read is said.
describe('paging, return and the roster', () => {
  const all = Array.from({ length: 120 }, (_, i) => ({
    ...MISSED_ATTEMPT,
    attempt_id: `att-${String(i).padStart(3, '0')}`,
    note: `row ${i}`,
    attempted_at: new Date(Date.UTC(2026, 8, 7, 18, 0, 0) - i * 60000).toISOString(),
  }));
  let server: Array<Record<string, unknown>> = all;
  let rosterFails = 0;

  function pagedFetch() {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      if (url.pathname.includes('/athletes/list')) {
        if (rosterFails > 0) { rosterFails -= 1; return { ok: false, json: async () => ({}) } as Response; }
        return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }) } as Response;
      }
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const beforeAt = url.searchParams.get('before_at');
      const beforeId = url.searchParams.get('before_id');
      const eligible = server.filter((r) => !beforeAt
        || String(r.attempted_at) < beforeAt
        || (String(r.attempted_at) === beforeAt && String(r.attempt_id) < String(beforeId)));
      return { ok: true, json: async () => ({ items: eligible.slice(0, limit), has_more: eligible.length > limit }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function pickAthlete() {
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });
  }

  beforeEach(() => { server = all; rosterFails = 0; global.fetch = pagedFetch(); });

  test('Show older reaches every attempt, none repeated', async () => {
    await pickAthlete();
    await screen.findByText('row 0');
    expect(screen.queryByText('row 50')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older' })); });
    await screen.findByText('row 50');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older' })); });
    await screen.findByText('row 119');
    expect(screen.getAllByText(/^row \d+$/)).toHaveLength(120);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  test('a return shows the athlete\'s new attempt and keeps the older rows already loaded', async () => {
    await pickAthlete();
    await screen.findByText('row 0');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older' })); });
    await screen.findByText('row 60');
    server = [{ ...MISSED_ATTEMPT, attempt_id: 'att-new', note: 'brand new', attempted_at: '2026-09-07T18:05:00.000Z' }, ...all];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await screen.findByText('brand new');
    expect(screen.getByText('row 60')).toBeTruthy();
  });

  // 27C-F7: more rows than ten pages of 200.
  test('a re-read keeps every loaded row past 2,000, and reads rows added while it was out', async () => {
    const many = Array.from({ length: 2101 }, (_, i) => ({
      ...MISSED_ATTEMPT,
      attempt_id: `att-${String(i).padStart(4, '0')}`,
      note: `row ${i}`,
      attempted_at: new Date(Date.UTC(2026, 8, 7, 18, 0, 0) - i * 60000).toISOString(),
    }));
    server = many;
    const paged = pagedFetch() as unknown as (input: RequestInfo | URL) => Promise<Response>;
    // Show older is answered in pages of 1,050 here, so two presses load all.
    // The first page of the re-read can be held back until the test releases it.
    let holdReread = false;
    let release = () => {};
    const limits: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      const older = url.searchParams.has('before_id') && !url.searchParams.has('limit');
      if (older) url.searchParams.set('limit', '1050');
      if (url.searchParams.get('limit') === '200') limits.push(url.search);
      if (holdReread && url.searchParams.get('limit') === '200') {
        holdReread = false;
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return paged(url.toString());
    }) as unknown as typeof fetch;
    const shown = () => screen.getByText(/^row 0$/).closest('ul')!.children.length;
    const showOlder = async () => {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older' })); });
    };

    await pickAthlete();
    await screen.findByText('row 0');
    await showOlder();
    expect(shown()).toBe(1100);

    // A return starts the re-read; Show older lands while its first page is out.
    holdReread = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await showOlder();
    expect(shown()).toBe(2101);
    await act(async () => { release(); });

    expect(limits.length).toBe(11);
    expect(shown()).toBe(2101);
    expect(screen.getByText('row 2100')).toBeTruthy();
  }, 120000);

  test('a failed roster read says so and Try again fills the picker', async () => {
    rosterFails = 1;
    await act(async () => { render(<AttemptLogPage />); });
    await screen.findByText('Could not read the athlete list.');
    expect(screen.queryByRole('option', { name: 'Jordan P.' })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(await screen.findByRole('option', { name: 'Jordan P.' })).toBeTruthy();
    expect(screen.queryByText('Could not read the athlete list.')).toBeNull();
  });
});

// ATTEMPTS-1 (26E-F3, 26B-F5 coach half): a "Drill assignment" attempt names
// which of the athlete's assignments it was for (OVERWATCH on #2645: Q2 A, the
// pick is required; Q3 A, a finished assignment still names on the card).
describe('ATTEMPTS-1 the drill assignment an attempt was for', () => {
  const ASSIGNMENTS = [
    { assignment_id: 'asg-open', drill_name: 'Jab ladder', drill_display_name: 'Jab ladder', status: 'assigned', due_date: '2026-12-20' },
    { assignment_id: 'asg-doing', drill_name: 'Slip rope', drill_display_name: 'Slip rope', status: 'in_progress', due_date: null },
    { assignment_id: 'asg-done', drill_name: 'Shadow 3x3', drill_display_name: 'Shadow 3x3', status: 'completed', due_date: null },
  ];
  type Opts = { attempts?: unknown[]; assignments?: unknown[]; assignmentFails?: number };

  function assignmentFetch(capture: { posts: unknown[]; urls: string[] }, opts: Opts = {}) {
    let fails = opts.assignmentFails ?? 0;
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      capture.urls.push(url);
      if (url.includes('/training-attempts') && init?.method === 'POST') {
        capture.posts.push(JSON.parse(String(init.body)));
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (url.includes('/training-attempts')) {
        return { ok: true, json: async () => ({ items: opts.attempts ?? [MISSED_ATTEMPT] }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        if (fails > 0) { fails -= 1; return { ok: false, json: async () => ({}) } as Response; }
        const athlete = new URL(url, 'http://x').searchParams.get('athlete_id');
        return { ok: true, json: async () => ({ items: athlete === 'ath-1' ? (opts.assignments ?? ASSIGNMENTS) : [] }) } as Response;
      }
      if (url.includes('/athletes/list')) {
        return { ok: true, json: async () => ({ items: [
          { athlete_id: 'ath-1', full_name: 'Jordan P.' },
          { athlete_id: 'ath-2', full_name: 'Riley Q.' },
        ] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function open(capture: { posts: unknown[]; urls: string[] }, opts: Opts = {}) {
    global.fetch = assignmentFetch(capture, opts);
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'drill_assignment' } });
    });
  }

  test('the picker lists only the athlete\'s open assignments, and the pick is posted as the context id', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture);

    const picker = await screen.findByLabelText('Which assignment');
    const labels = Array.from((picker as HTMLSelectElement).options).map((o) => o.textContent);
    expect(labels).toEqual(['Choose an assignment', 'Jab ladder · due 2026-12-20', 'Slip rope']);
    expect(capture.urls.some((u) => u.includes('/progression/assignments?athlete_id=ath-1'))).toBe(true);

    await act(async () => {
      fireEvent.change(picker, { target: { value: 'asg-doing' } });
      fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '8' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(capture.posts).toHaveLength(1);
    expect(capture.posts[0]).toMatchObject({ athlete_id: 'ath-1', context_type: 'drill_assignment', context_id: 'asg-doing' });
  });

  test('with no assignment picked, nothing leaves the page and the coach is told to pick one', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture);
    await screen.findByLabelText('Which assignment');
    await act(async () => { fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '8' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(capture.posts).toHaveLength(0);
    expect(screen.getByText('Pick which drill assignment this attempt was for.')).toBeTruthy();
  });

  test('an athlete with no open assignments is told so, and nothing is recorded', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture, { assignments: [ASSIGNMENTS[2]] });

    expect(await screen.findByText(/This athlete has no open drill assignments/)).toBeTruthy();
    expect(screen.queryByLabelText('Which assignment')).toBeNull();
    await act(async () => { fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '8' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
    expect(capture.posts).toHaveLength(0);
  });

  test('a failed read is said with Try again, never shown as no assignments', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture, { assignmentFails: 1 });

    expect(await screen.findByText(/Could not read this athlete's drill assignments/)).toBeTruthy();
    expect(screen.queryByText(/no open drill assignments/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(await screen.findByLabelText('Which assignment')).toBeTruthy();
  });

  test('a failed re-read keeps the list but says it may be out of date', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture);
    await screen.findByLabelText('Which assignment');
    const fetchMock = global.fetch as unknown as jest.Mock;
    const ok = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      (String(input).includes('/progression/assignments') ? ({ ok: false, json: async () => ({}) } as Response) : ok(input, init)));
    // A return less than the hook's 1 s gap after the last read is deferred to a catch-up read at the end of the
    // gap, which can land after findByText's 1 s wait. Move the clock past the gap so the return is read now.
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 1100);
    await act(async () => { window.dispatchEvent(new Event('focus')); });

    expect(await screen.findByText(/the list below may be out of date/)).toBeTruthy();
    expect(screen.getByLabelText('Which assignment')).toBeTruthy();
  });

  test('when the names cannot be read, the card says so rather than a bare context', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    global.fetch = assignmentFetch(capture, { assignmentFails: 99, attempts: [
      { ...MISSED_ATTEMPT, attempt_id: 'a1', context_type: 'drill_assignment', context_id: 'asg-done', note: 'one' },
    ] });
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });

    expect(await screen.findByText(/drill assignment \(name could not be read\)/)).toBeTruthy();
  });

  test('switching athlete clears the pick, and the next athlete\'s list is their own', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture);
    await act(async () => {
      fireEvent.change(await screen.findByLabelText('Which assignment'), { target: { value: 'asg-open' } });
    });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } }); });

    expect(await screen.findByText(/This athlete has no open drill assignments/)).toBeTruthy();
    await act(async () => { fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '8' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });
    expect(capture.posts).toHaveLength(0);
  });

  test('another context sends no context id, even after an assignment was picked', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    await open(capture);
    await act(async () => {
      fireEvent.change(await screen.findByLabelText('Which assignment'), { target: { value: 'asg-open' } });
      fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'open_floor' } });
      fireEvent.change(screen.getByLabelText(/Achieved/), { target: { value: '8' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); });

    expect(capture.posts).toHaveLength(1);
    expect(capture.posts[0]).toMatchObject({ context_type: 'open_floor' });
    expect(capture.posts[0]).not.toHaveProperty('context_id');
  });

  test('the attempt card names its assignment, a finished one too; an id not in the list says so', async () => {
    const capture = { posts: [] as unknown[], urls: [] as string[] };
    global.fetch = assignmentFetch(capture, { attempts: [
      { ...MISSED_ATTEMPT, attempt_id: 'a1', context_type: 'drill_assignment', context_id: 'asg-done', note: 'one' },
      { ...MISSED_ATTEMPT, attempt_id: 'a2', context_type: 'drill_assignment', context_id: 'asg-gone', note: 'two' },
      { ...MISSED_ATTEMPT, attempt_id: 'a3', context_type: 'drill_assignment', context_id: null, note: 'three' },
    ] });
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });

    expect(await screen.findByText(/drill assignment: Shadow 3x3/)).toBeTruthy();
    expect(screen.getByText(/drill assignment \(assignment not found\)/)).toBeTruthy();
    expect(screen.getAllByText(/drill assignment/)).toHaveLength(3);
  });
});

describe('ATTEMPTLINK-1 one id per press, the session an attempt was for, only what was sent is cleared', () => {
  const SESSIONS = [
    { session_id: 'ses-2', date: '2026-12-10', session_type: 'sparring' },
    { session_id: 'ses-1', date: '2026-12-08', session_type: null },
  ];
  type Opts = { sessions?: unknown[]; failPosts?: number; gate?: Promise<void> | null; sessionsFail?: boolean };

  function linkFetch(capture: { posts: Array<Record<string, unknown>> }, opts: Opts = {}) {
    let fails = opts.failPosts ?? 0;
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/training-attempts') && init?.method === 'POST') {
        capture.posts.push(JSON.parse(String(init.body)));
        if (opts.gate) await opts.gate;
        if (fails > 0) { fails -= 1; return { ok: false, status: 500, json: async () => ({}) } as Response; }
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (url.includes('/training-attempts')) return { ok: true, json: async () => ({ items: [] }) } as Response;
      if (url.includes('/sessions/list')) {
        if (opts.sessionsFail) return { ok: false, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ items: opts.sessions ?? SESSIONS }) } as Response;
      }
      if (url.includes('/athletes/list')) {
        return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function open(capture: { posts: Array<Record<string, unknown>> }, opts: Opts = {}) {
    global.fetch = linkFetch(capture, opts);
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });
  }
  const record = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record attempt' })); }); };
  const type = async (label: RegExp, value: string) => { await act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }); };

  test('a retry of the same values sends the same attempt_id; a changed value sends a new one', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture, { failPosts: 2 });
    await type(/Achieved/, '12');
    await record();
    await record();
    expect(capture.posts).toHaveLength(2);
    expect(capture.posts[0].attempt_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(capture.posts[1].attempt_id).toBe(capture.posts[0].attempt_id);
    await type(/Achieved/, '13');
    await record();
    expect(capture.posts[2].attempt_id).not.toBe(capture.posts[0].attempt_id);
  });

  test('two real attempts with the same numbers, one after the other, are two ids', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture);
    await type(/Achieved/, '12');
    await record();
    await type(/Achieved/, '12');
    await record();
    expect(capture.posts).toHaveLength(2);
    expect(capture.posts[1].attempt_id).not.toBe(capture.posts[0].attempt_id);
  });

  test('text typed while a save runs is kept when it succeeds', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await open(capture, { gate });
    await type(/Achieved/, '12');
    await type(/Note/, 'first');
    await record();
    await type(/Note/, 'first and next one');
    await act(async () => { release(); });
    expect((screen.getByLabelText(/Achieved/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Note/) as HTMLInputElement).value).toBe('first and next one');
  });

  test('an attempt saved after the coach moved off that athlete makes no sound', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await open(capture, { gate });
    await type(/Achieved/, '12');
    await record();
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: '' } }); });
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
    await act(async () => { release(); });
    expect(capture.posts).toHaveLength(1);
    expect(mockSounds).toEqual([]);
  });

  test('on "Session" the coach picks one of the athlete\'s sessions and the pick is posted as the context id', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture);
    await act(async () => { fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'session' } }); });
    const picker = await screen.findByLabelText('Which session');
    expect((picker as HTMLSelectElement).options).toHaveLength(3);
    await record();
    expect(capture.posts).toHaveLength(0);
    await type(/Achieved/, '8');
    await act(async () => { fireEvent.change(picker, { target: { value: 'ses-2' } }); });
    await record();
    expect(capture.posts).toHaveLength(1);
    expect(capture.posts[0]).toMatchObject({ context_type: 'session', context_id: 'ses-2' });
  });

  test('an athlete with no readable sessions is told so and the choice goes back to open floor', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture, { sessions: [] });
    await act(async () => { fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'session' } }); });
    await screen.findByText(/no sessions you can read/);
    expect((screen.getByLabelText('Context (where it happened)') as HTMLSelectElement).value).toBe('open_floor');
    await type(/Achieved/, '8');
    await record();
    expect(capture.posts[0]).toMatchObject({ context_type: 'open_floor' });
    expect(capture.posts[0]).not.toHaveProperty('context_id');
  });

  test('an old empty sessions list does not send a later "Session" choice back to open floor', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    const state = { sessions: [] as unknown[] };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/sessions/list')) return { ok: true, json: async () => ({ items: state.sessions }) } as Response;
      return (linkFetch(capture) as unknown as (i: RequestInfo | URL, n?: RequestInit) => Promise<Response>)(input, init);
    }) as unknown as typeof fetch;
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });
    const ctx = () => screen.getByLabelText('Context (where it happened)') as HTMLSelectElement;
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'session' } }); });
    await screen.findByText(/no sessions you can read/);
    expect(ctx().value).toBe('open_floor');
    state.sessions = SESSIONS;
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'session' } }); });
    expect(await screen.findByLabelText('Which session')).toBeTruthy();
    expect(ctx().value).toBe('session');
  });

  // CLASSLINE-1 (33A-F2): the line says why the form went back to open floor; it goes once that stops
  // being the reason.
  test('CLASSLINE-1: the no-sessions line goes when the coach changes the context, and does not come back on a chosen open floor', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture, { sessions: [] });
    const ctx = () => screen.getByLabelText('Context (where it happened)') as HTMLSelectElement;
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'session' } }); });
    await screen.findByText(/no sessions you can read/);
    expect(ctx().value).toBe('open_floor');
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'assessment' } }); });
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'open_floor' } }); });
    expect(ctx().value).toBe('open_floor');
    expect(screen.queryByText(/no sessions you can read/)).toBeNull();
  });

  test('CLASSLINE-1: once the list returns a session, a later open floor does not say the athlete has none', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    const state = { sessions: [] as unknown[] };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/sessions/list')) return { ok: true, json: async () => ({ items: state.sessions }) } as Response;
      return (linkFetch(capture) as unknown as (i: RequestInfo | URL, n?: RequestInit) => Promise<Response>)(input, init);
    }) as unknown as typeof fetch;
    await act(async () => { render(<AttemptLogPage />); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } }); });
    const ctx = () => screen.getByLabelText('Context (where it happened)') as HTMLSelectElement;
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'session' } }); });
    await screen.findByText(/no sessions you can read/);
    state.sessions = SESSIONS;
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'session' } }); });
    expect(await screen.findByLabelText('Which session')).toBeTruthy();
    await act(async () => { fireEvent.change(ctx(), { target: { value: 'open_floor' } }); });
    expect(screen.queryByText(/no sessions you can read/)).toBeNull();
  });

  test('a failed sessions read is said with Try again, never shown as no sessions', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    await open(capture, { sessionsFail: true });
    await act(async () => { fireEvent.change(screen.getByLabelText('Context (where it happened)'), { target: { value: 'session' } }); });
    await screen.findByText(/Could not read this athlete's sessions\./);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText(/no sessions you can read/)).toBeNull();
  });
});
