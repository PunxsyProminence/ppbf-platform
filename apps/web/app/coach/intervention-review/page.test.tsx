/**
 * @jest-environment jsdom
 */

// What We Learned (loop-closing) page. What these pin: the full chain
// renders in order (decision, planned, actual, evidence, learned) with an
// unreviewed execution honestly labeled; recording a review posts the
// three SEPARATE answers with no score field anywhere; and counterevidence
// renders as evidence, not hidden.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { PASSBOOK_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import InterventionReviewPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// A plain anchor that runs the link's own onClick, as next/link does, without
// navigating (the pattern of the Escalations test, lane AS-5).
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className, onClick }: {
    readonly children: React.ReactNode;
    readonly href: string;
    readonly className?: string;
    readonly onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  }) => (
    <a href={href} className={className} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a>
  ),
}));

const CHAIN_ITEM = {
  execution: {
    execution_id: 'ex-1',
    athlete_name: 'Jordan P.',
    athlete_id: 'ath-1',
    protocol_title: 'Round-3 endurance block',
    protocol_id: 'p-1',
    protocol_version: 1,
    status: 'completed',
    planned_exposure: { rounds: 6 },
    actual_exposure: { rounds: 3 },
    adherence: 'under_delivered',
    deviations: 'cut to 3 rounds',
    stop_change_reason: '',
    created_at: '2026-08-16T00:00:00.000Z',
  },
  decision_text: 'run the endurance block twice weekly',
  evidence: [
    {
      link_id: 'l-1', evidence_role: 'counterevidence', source_kind: 'training_attempt',
      source_id: 'att-9', note: 'round-3 output fell again', status: 'active', removed_reason: '',
      source_admissible: true,
      source_record: { recorded_on: '2026-08-14T16:00:00.000Z', description: '9 reps (target 12), session' },
    },
    // A pre-gate film-study link whose proposal is not accepted: the API
    // annotates it and the page must stamp it, not hide it.
    {
      link_id: 'l-2', evidence_role: 'immediate_post', source_kind: 'film_study',
      source_id: 'prop-7', note: '', status: 'active', removed_reason: '',
      source_admissible: false,
      inadmissible_reason: 'film_study_not_accepted',
      source_record: { recorded_on: '2026-08-15T16:00:00.000Z', description: 'observation not accepted' },
    },
  ],
  review: null,
};

// What the picker is given for an execution (25B-F5).
const ELIGIBLE = {
  records: [
    {
      source_kind: 'training_attempt', source_id: 'att-12', recorded_on: '2026-08-14T16:00:00.000Z',
      description: '12 reps, session', source_admissible: true, inadmissible_reason: null,
    },
    {
      source_kind: 'assessment', source_id: 'assess-4', recorded_on: '2026-08-13',
      description: '10-m sprint: 2.1 s', source_admissible: true, inadmissible_reason: null,
    },
    {
      source_kind: 'readiness', source_id: 'ready-2', recorded_on: '2026-08-12T16:00:00.000Z',
      description: 'score 6 (energy)', source_admissible: false, inadmissible_reason: 'readiness_not_validated',
    },
  ],
  more: ['assessment'],
};
const isPicker = (input: RequestInfo | URL) => String(input).includes('eligible_for=');
const pickerAnswer = () => ({ ok: true, json: async () => ELIGIBLE }) as Response;
const recordSelect = () => screen.getByLabelText('Record') as HTMLSelectElement;

function mockFetch(capture: { posts: unknown[] }) {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (isPicker(input)) return pickerAnswer();
    if (url.includes('/intervention-review') && init?.method === 'POST') {
      capture.posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    if (url.includes('/intervention-review')) {
      return { ok: true, json: async () => ({ items: [CHAIN_ITEM] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the chain renders in order with counterevidence visible and the unreviewed state honest', async () => {
  global.fetch = mockFetch({ posts: [] });

  await act(async () => {
    render(<InterventionReviewPage />);
  });

  expect(await screen.findByText('Decision')).toBeTruthy();
  expect(screen.getByText('run the endurance block twice weekly')).toBeTruthy();
  expect(screen.getByText(/rounds: 6/)).toBeTruthy();
  expect(screen.getByText(/rounds: 3 — adherence under delivered/)).toBeTruthy();
  expect(screen.getByText('counterevidence')).toBeTruthy();
  expect(screen.getByText(/round-3 output fell again/)).toBeTruthy();
  expect(screen.getByText('Not yet reviewed by a human.')).toBeTruthy();

  // The inadmissible film-study row is stamped on the restricted rung, and STILL
  // rendered -- annotation, never a hidden row; the admissible row wears no
  // such stamp.
  const stamp = screen.getByText('inadmissible — no accepted proposal');
  // The restricted rung, not the medical-stop mark (OW25-48 A; lane U1, SC2-2).
  expect(stamp.className).toContain('badge--restricted');
  expect(stamp.className).not.toContain('badge--locked');
  // The record in words, never its id (25B-F5).
  expect(screen.getByText(/film study: observation not accepted, August 15, 2026/)).toBeTruthy();
  expect(screen.getByText(/training attempt: 9 reps \(target 12\), session, August 14, 2026/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/att-9|prop-7/);
});

// Lane AS-11 (app scrub CF-15; Q4 = A): the athlete's name on a record opens
// their Passbook, in page memory on a plain click, never in the address.
describe('the athlete\'s name opens their Passbook (lane AS-11)', () => {
  afterEach(() => {
    takeArrivalAthlete(PASSBOOK_PAGE);
  });

  test('a plain click hands the record\'s athlete to Passbook; another tab gets nothing; no id is in the address', async () => {
    global.fetch = mockFetch({ posts: [] });
    await act(async () => {
      render(<InterventionReviewPage />);
    });
    const link = await screen.findByRole('link', { name: 'Jordan P.' });
    expect(link.getAttribute('href')).toBe('/coach/passbook');
    expect(link.className).toContain('min-h-[var(--tap)]');
    expect(link.className).toContain('text-[length:var(--t-md)]');
    fireEvent.click(link, { metaKey: true });
    expect(takeArrivalAthlete(PASSBOOK_PAGE)).toBeNull();
    fireEvent.click(link);
    expect(takeArrivalAthlete(PASSBOOK_PAGE)).toBe('ath-1');
  });

  test('a record with no name keeps its plain id and is not a link', async () => {
    const nameless = { ...CHAIN_ITEM, execution: { ...CHAIN_ITEM.execution, athlete_name: null } };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ items: [nameless] }) })) as unknown as typeof fetch;
    await act(async () => {
      render(<InterventionReviewPage />);
    });
    expect(await screen.findByText(/ath-1/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'ath-1' })).toBeNull();
    expect(screen.getAllByRole('link').every((link) => link.getAttribute('href') !== '/coach/passbook')).toBe(true);
  });
});

test('recording a review posts three separate answers -- no score field exists to post', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<InterventionReviewPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Review outcome' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'declined' } });
    fireEvent.change(screen.getByLabelText('The belief we tested'), { target: { value: 'contradicted' } });
    fireEvent.change(screen.getByLabelText('What it revealed'), { target: { value: 'intervention_non_response' } });
    fireEvent.change(screen.getByLabelText('What happened, in your words (required)'), {
      target: { value: 'output fell further despite full delivery' },
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
  });

  expect(capture.posts).toHaveLength(1);
  const posted = capture.posts[0] as Record<string, unknown>;
  expect(posted).toMatchObject({
    action: 'review_outcome',
    execution_id: 'ex-1',
    performance_result: 'declined',
    hypothesis_result: 'contradicted',
    learning_signal: 'intervention_non_response',
    performance_notes: 'output fell further despite full delivery',
  });
  expect(posted).not.toHaveProperty('score');
  expect(posted).not.toHaveProperty('effectiveness');
  expect(posted).not.toHaveProperty('information_gain');
});

test('linking evidence posts a semantic role and typed source', async () => {
  const capture = { posts: [] as unknown[] };
  global.fetch = mockFetch(capture);

  await act(async () => {
    render(<InterventionReviewPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Link evidence' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Evidence role'), { target: { value: 'retention' } });
    fireEvent.change(screen.getByLabelText('Source kind'), { target: { value: 'assessment' } });
  });
  await act(async () => {
    fireEvent.change(recordSelect(), { target: { value: 'assess-4' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Link it' }));
  });

  expect(capture.posts).toHaveLength(1);
  expect(capture.posts[0]).toMatchObject({
    action: 'link_evidence',
    execution_id: 'ex-1',
    evidence_role: 'retention',
    source_kind: 'assessment',
    source_id: 'assess-4',
  });
});

// Lane N3-02: unlinking evidence. The stand-in below answers the way the
// route does -- a removal stamps the link and the next GET returns it stamped
// -- so "what the coach sees next" is read off a reload, not off the click.

type LinkFixture = Omit<(typeof CHAIN_ITEM)['evidence'][number], 'source_record'>
  & { source_record: { recorded_on: string; description: string } | null };
type ChainFixture = Omit<typeof CHAIN_ITEM, 'evidence'> & { evidence: LinkFixture[] };

function unlinkServer(options: { refuse?: { status: number; error?: string }; start?: ChainFixture } = {}) {
  const patches: Array<Record<string, unknown>> = [];
  let current: ChainFixture = options.start ?? CHAIN_ITEM;
  const fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      patches.push(body);
      if (options.refuse) {
        const { status, error } = options.refuse;
        return { ok: false, status, json: async () => (error ? { error } : {}) } as Response;
      }
      current = {
        ...current,
        evidence: current.evidence.map((link) => (link.link_id === body.link_id
          ? { ...link, status: 'removed', removed_reason: String(body.removed_reason) }
          : link)),
      };
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [current] }) } as Response;
  }) as unknown as typeof fetch;
  return { fetchMock, patches };
}

async function openPage(): Promise<void> {
  await act(async () => {
    render(<InterventionReviewPage />);
  });
  await screen.findByText('Decision');
}

async function openPageWithUnmount(): Promise<{ unmount: () => void }> {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<InterventionReviewPage />);
  });
  await screen.findByText('Decision');
  return { unmount: result.unmount };
}

async function click(name: string, index = 0): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name })[index]);
  });
}

async function typeReason(value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Why does this no longer count? (required)'), { target: { value } });
  });
}

describe('unlinking evidence', () => {
  test('each active link can be removed; a link is not removed without a reason, and nothing is sent', async () => {
    const server = unlinkServer();
    global.fetch = server.fetchMock;
    await openPage();

    expect(screen.getAllByRole('button', { name: 'Remove link' })).toHaveLength(2);

    await click('Remove link');
    await click('Remove it');
    expect(server.patches).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('Say why this link no longer counts before removing it.');

    await typeReason('   ');
    await click('Remove it');
    expect(server.patches).toHaveLength(0);
  });

  test('removing sends the link and the reason, and the reloaded row is stamped removed with no control left on it', async () => {
    const server = unlinkServer();
    global.fetch = server.fetchMock;
    await openPage();

    await click('Remove link');
    await typeReason("  that was another athlete's round  ");
    await click('Remove it');

    expect(server.patches).toEqual([
      { action: 'remove_evidence', link_id: 'l-1', removed_reason: "that was another athlete's round" },
    ]);
    // The row is still on the record, saying why it no longer counts...
    expect(screen.getByText(/training attempt: 9 reps/).textContent)
      .toContain("(removed: that was another athlete's round)");
    // ...the form is gone, and only the other link can still be removed.
    expect(screen.queryByRole('button', { name: 'Remove it' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove link' })).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('each inadmissible row says its own reason', async () => {
    const reasons: Array<[string, string, string]> = [
      ['readiness', 'readiness_not_validated', 'inadmissible — readiness method not validated'],
      ['readiness', 'readiness_value_out_of_range', 'inadmissible — readiness value outside the valid range'],
      ['readiness', 'readiness_missing', 'inadmissible — the readiness record is gone'],
      ['film_study', 'film_study_missing', 'inadmissible — the proposal record is gone'],
    ];
    const second = CHAIN_ITEM.evidence[1];
    for (const [kind, reason, words] of reasons) {
      const server = unlinkServer({
        start: { ...CHAIN_ITEM, evidence: [{ ...second, source_kind: kind, source_id: 'x-1', inadmissible_reason: reason, source_record: null }] },
      });
      global.fetch = server.fetchMock;
      const { unmount } = await openPageWithUnmount();
      const row = screen.getByText(/the record is not available/);
      expect(row.textContent).not.toContain('x-1');
      expect(row.textContent).toContain(words);
      expect(row.textContent).not.toContain('no accepted proposal');
      unmount();
    }
  });

  test('a link that arrives already removed shows its reason and offers nothing', async () => {
    const [first, second] = CHAIN_ITEM.evidence;
    const server = unlinkServer({
      start: { ...CHAIN_ITEM, evidence: [{ ...first, status: 'removed', removed_reason: 'linked twice' }, second] },
    });
    global.fetch = server.fetchMock;
    await openPage();

    expect(screen.getByText(/training attempt: 9 reps/).textContent).toContain('(removed: linked twice)');
    expect(screen.getAllByRole('button', { name: 'Remove link' })).toHaveLength(1);
  });

  test('a link whose source is inadmissible keeps its stamp, and can be removed like any other', async () => {
    const server = unlinkServer();
    global.fetch = server.fetchMock;
    await openPage();

    // The second active link is the film-study one with no accepted proposal.
    await click('Remove link', 1);
    await typeReason('proposal was never accepted');
    await click('Remove it');

    expect(server.patches).toEqual([
      { action: 'remove_evidence', link_id: 'l-2', removed_reason: 'proposal was never accepted' },
    ]);
    const row = screen.getByText(/film study: observation/);
    expect(row.textContent).toContain('inadmissible — no accepted proposal');
    expect(row.textContent).toContain('(removed: proposal was never accepted)');
  });

  test.each<[number, string | undefined, string]>([
    [403, 'Forbidden: coach is not assigned to athlete', 'Forbidden: coach is not assigned to athlete'],
    [404, undefined, 'Unable to remove the link. (404)'],
  ])('a removal the server refuses (%i) says so and leaves the link as it was', async (status, error, shown) => {
    const server = unlinkServer({ refuse: { status, error } });
    global.fetch = server.fetchMock;
    await openPage();

    await click('Remove link');
    await typeReason('not mine to remove');
    await click('Remove it');

    expect(server.patches).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain(shown);
    expect(screen.getByRole('alert').textContent).toContain('Failed');
    expect(screen.getByText(/training attempt: 9 reps/).textContent).not.toContain('(removed');
    // Still open with what was typed, so nothing has to be re-entered.
    expect((screen.getByLabelText('Why does this no longer count? (required)') as HTMLInputElement).value)
      .toBe('not mine to remove');
  });

  test('a removal that is saved while the reload fails is shown as saved: form closed and the link stamped removed', async () => {
    const patches: unknown[] = [];
    let saved = false;
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push(JSON.parse(String(init.body)));
        saved = true;
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (saved) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, json: async () => ({ items: [CHAIN_ITEM] }) } as Response;
    }) as unknown as typeof fetch;
    await openPage();

    await click('Remove link');
    await typeReason('linked the wrong attempt');
    await click('Remove it');

    expect(patches).toHaveLength(1);
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Saved');
    expect(alert).toContain('The list could not be refreshed. Reload the page to see the latest.');
    expect(alert).not.toContain('Failed');
    // No open form inviting a second removal, which the server would answer 404...
    expect(screen.queryByRole('button', { name: 'Remove it' })).toBeNull();
    // ...and the link reads as the server left it, though the reload never came back.
    expect(screen.getByText(/training attempt: 9 reps/).textContent).toContain('(removed: linked the wrong attempt)');
    expect(screen.getAllByRole('button', { name: 'Remove link' })).toHaveLength(1);
    // The other link is untouched.
    expect(screen.getByText(/film study: observation/).textContent).not.toContain('(removed');
  });

  test('linking evidence shares that handling: saved while the reload fails closes the form and says saved', async () => {
    let saved = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (isPicker(input)) return pickerAnswer();
      if (init?.method === 'POST') {
        saved = true;
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      if (saved) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, json: async () => ({ items: [CHAIN_ITEM] }) } as Response;
    }) as unknown as typeof fetch;
    await openPage();

    await click('Link evidence');
    await act(async () => {
      fireEvent.change(recordSelect(), { target: { value: 'att-12' } });
    });
    await click('Link it');

    expect(screen.getByRole('alert').textContent).toContain('Saved');
    expect(screen.queryByRole('button', { name: 'Link it' })).toBeNull();
  });

  test('Cancel closes the form and sends nothing', async () => {
    const server = unlinkServer();
    global.fetch = server.fetchMock;
    await openPage();

    await click('Remove link');
    await typeReason('changed my mind');
    await click('Cancel');

    expect(server.patches).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Remove it' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove link' })).toHaveLength(2);

    // Reopened, the reason typed before is not waiting to be sent by accident.
    await click('Remove link');
    expect((screen.getByLabelText('Why does this no longer count? (required)') as HTMLInputElement).value).toBe('');
  });

  test('an execution with no evidence says so and offers nothing to remove', async () => {
    const server = unlinkServer({ start: { ...CHAIN_ITEM, evidence: [] } });
    global.fetch = server.fetchMock;
    await openPage();

    expect(screen.getByText('No evidence linked yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
  });
});

// Issue #1481 (Jason, 2026-10-12: "6B"): a reopened record shows no standing
// verdict, and its earlier verdict appears as history, labelled as retired
// when the record was reopened. Plain text: no alert, no warning.
test('a reopened record shows no standing verdict and its earlier verdicts as history', async () => {
  const reopened = {
    ...CHAIN_ITEM,
    execution: { ...CHAIN_ITEM.execution, status: 'in_progress' },
    review: null,
    review_history: [
      {
        review_id: 'rev-2', performance_result: 'improved', performance_notes: 'held through four rounds',
        hypothesis_result: 'supported', learning_signal: 'prior_belief_strengthened', learning_notes: '',
        retired_on_reopen: true, retired_at: '2026-10-12T15:00:00.000Z', reviewed_at: '2026-10-10T15:00:00.000Z',
      },
      {
        review_id: 'rev-1', performance_result: 'unchanged', performance_notes: 'too early to tell',
        hypothesis_result: 'unresolved', learning_signal: 'unresolved', learning_notes: '',
        retired_on_reopen: false, retired_at: '2026-10-10T15:00:00.000Z', reviewed_at: '2026-10-08T15:00:00.000Z',
      },
    ],
  };
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ items: [reopened] }) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<InterventionReviewPage />);
  });

  expect(await screen.findByText('No standing verdict since the record was reopened.')).toBeTruthy();
  expect(screen.queryByText('Not yet reviewed by a human.')).toBeNull();
  expect(screen.getByText('Earlier verdicts')).toBeTruthy();
  const items = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
  const retired = items.filter((text) => text.includes('held through four rounds')).pop();
  const replaced = items.filter((text) => text.includes('too early to tell')).pop();
  expect(retired).toMatch(/^Retired when the record was reopened, October 12, 2026: improved/);
  expect(replaced).toMatch(/^Replaced by a later review, October 10, 2026: unchanged/);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a record with no history shows no "Earlier verdicts" section', async () => {
  global.fetch = mockFetch({ posts: [] });
  await act(async () => {
    render(<InterventionReviewPage />);
  });
  await screen.findByText('Decision');
  expect(screen.queryByText('Earlier verdicts')).toBeNull();
});

test('an empty history list shows no "Earlier verdicts" section and reads as not yet reviewed', async () => {
  const unreviewed = { ...CHAIN_ITEM, review: null, review_history: [] };
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ items: [unreviewed] }) }) as Response) as unknown as typeof fetch;
  await act(async () => {
    render(<InterventionReviewPage />);
  });
  expect(await screen.findByText('Not yet reviewed by a human.')).toBeTruthy();
  expect(screen.queryByText('Earlier verdicts')).toBeNull();
});

// Lane L2, item two: a review replaces whatever verdict stands. The verdict
// the screen was showing goes with it, so the server can refuse to replace one
// this reviewer has not seen.
describe('the verdict the screen was showing travels with the review', () => {
  async function reviewFrom(item: typeof CHAIN_ITEM | Record<string, unknown>, button: string) {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/intervention-review') && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [item] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<InterventionReviewPage />);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: button }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('What happened, in your words (required)'), {
        target: { value: 'held output through the third' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    });
    return posts;
  }

  test('a first review says the screen showed no verdict', async () => {
    const posts = await reviewFrom(CHAIN_ITEM, 'Review outcome');

    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ action: 'review_outcome', execution_id: 'ex-1' });
    expect(posts[0]).toHaveProperty('expected_review_id', null);
  });

  test('a re-review names the verdict it replaces', async () => {
    const reviewed = {
      ...CHAIN_ITEM,
      review: {
        review_id: 'rev-7', performance_result: 'improved', performance_notes: 'held through four rounds',
        hypothesis_result: 'supported', learning_signal: 'prior_belief_strengthened', learning_notes: '',
        reviewed_at: '2026-10-10T15:00:00.000Z',
      },
    };
    const posts = await reviewFrom(reviewed, 'Re-review (supersedes)');

    expect(posts).toHaveLength(1);
    expect(posts[0]).toHaveProperty('expected_review_id', 'rev-7');
  });
});

describe('a review that is saved while the reload after it fails', () => {
  test('the verdict the server recorded is shown, and the next review from this screen names it', async () => {
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        // The route answers a review with the row it wrote.
        const item = {
          review_id: `rev-${posts.length}`, performance_result: body.performance_result,
          performance_notes: body.performance_notes, hypothesis_result: body.hypothesis_result,
          learning_signal: body.learning_signal, learning_notes: '', reviewed_at: '2026-10-13T15:00:00.000Z',
        };
        return { ok: true, json: async () => ({ item }) } as Response;
      }
      if (posts.length > 0) return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, json: async () => ({ items: [CHAIN_ITEM] }) } as Response;
    }) as unknown as typeof fetch;
    const review = async (button: string, notes: string) => {
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: button }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('What happened, in your words (required)'), { target: { value: notes } });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
      });
    };
    await act(async () => {
      render(<InterventionReviewPage />);
    });

    await review('Review outcome', 'held output through the third');

    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Saved');
    expect(alert).not.toContain('Failed');
    expect(screen.queryByText('Not yet reviewed by a human.')).toBeNull();
    expect(screen.getByText(/held output through the third/)).toBeTruthy();

    // The same coach reviews again without reloading: it names their own verdict.
    await review('Re-review (supersedes)', 'and the fourth');
    expect(posts).toHaveLength(2);
    expect(posts[0]).toHaveProperty('expected_review_id', null);
    expect(posts[1]).toHaveProperty('expected_review_id', 'rev-1');
  });
});

describe('a review that is saved, and the reload after it brings a newer verdict from someone else', () => {
  test('the list read after the save is what is shown, not the older answer to this save', async () => {
    // Codex P2 on #1568: another reviewer's verdict lands after this POST and
    // before the reload. The reload has it; the POST's answer must not put the
    // older one back over it.
    const posts: Array<Record<string, unknown>> = [];
    const verdict = (reviewId: string, notes: string) => ({
      review_id: reviewId, performance_result: 'improved', performance_notes: notes,
      hypothesis_result: 'supported', learning_signal: 'prior_belief_strengthened', learning_notes: '',
      reviewed_at: '2026-10-13T15:00:00.000Z',
    });
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ item: verdict('rev-mine', 'my verdict') }) } as Response;
      }
      const review = posts.length > 0 ? verdict('rev-theirs', 'recorded by another coach just after') : null;
      return { ok: true, json: async () => ({ items: [{ ...CHAIN_ITEM, review }] }) } as Response;
    }) as unknown as typeof fetch;
    const review = async (button: string, notes: string) => {
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: button }));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('What happened, in your words (required)'), { target: { value: notes } });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
      });
    };
    await act(async () => {
      render(<InterventionReviewPage />);
    });

    await review('Review outcome', 'my verdict');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/recorded by another coach just after/)).toBeTruthy();
    expect(screen.queryByText(/my verdict/)).toBeNull();

    // A re-review from this refreshed screen names the verdict it shows.
    await review('Re-review (supersedes)', 'having read theirs');
    expect(posts).toHaveLength(2);
    expect(posts[1]).toHaveProperty('expected_review_id', 'rev-theirs');
  });
});

// WRONGREC-1 (6B-F2): every execution is one athlete's. A review or an
// evidence link typed for one athlete's execution is never recorded on
// another's: each form opens empty, and Cancel empties it.
describe('WRONGREC-1 a form belongs to the execution it was opened for', () => {
  const FIRST_ITEM = {
    ...CHAIN_ITEM,
    execution: { ...CHAIN_ITEM.execution, execution_id: 'ex-a', athlete_id: 'ath-a', athlete_name: 'First Athlete' },
    evidence: [],
  };
  const SECOND_ITEM = {
    ...CHAIN_ITEM,
    execution: { ...CHAIN_ITEM.execution, execution_id: 'ex-b', athlete_id: 'ath-b', athlete_name: 'Second Athlete' },
    evidence: [],
  };

  function twoAthletesFetch(capture: { posts: Array<Record<string, unknown>> }) {
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isPicker(input)) return pickerAnswer();
      if (url.includes('/intervention-review') && init?.method === 'POST') {
        capture.posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ item: {} }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [FIRST_ITEM, SECOND_ITEM] }) } as Response;
    }) as unknown as typeof fetch;
  }

  const itemOf = (name: string) => screen.getAllByText(name)[0]!.closest('li') as HTMLElement;

  async function typeReviewForFirst() {
    await act(async () => {
      fireEvent.click(within(itemOf('First Athlete')).getByRole('button', { name: 'Review outcome' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('What happened'), { target: { value: 'declined' } });
      fireEvent.change(screen.getByLabelText('What happened, in your words (required)'), {
        target: { value: 'About the first athlete' },
      });
      fireEvent.change(screen.getByLabelText('Learning notes'), { target: { value: 'First athlete learning' } });
    });
  }

  test('WRONGREC-1 a review typed for one athlete opens empty on the next and is not recorded there', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    global.fetch = twoAthletesFetch(capture);
    await act(async () => { render(<InterventionReviewPage />); });
    await screen.findAllByText('First Athlete');
    await typeReviewForFirst();

    await act(async () => {
      fireEvent.click(within(itemOf('Second Athlete')).getByRole('button', { name: 'Review outcome' }));
    });
    expect((screen.getByLabelText('What happened') as HTMLSelectElement).value).toBe('unknown');
    expect((screen.getByLabelText('What happened, in your words (required)') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Learning notes') as HTMLInputElement).value).toBe('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    });
    // Whatever the server says of an empty review, nothing of the first athlete's went with it.
    for (const posted of capture.posts) {
      expect(posted.execution_id).toBe('ex-b');
      expect(JSON.stringify(posted)).not.toMatch(/first athlete/i);
    }
  });

  test('WRONGREC-1 Cancel empties the review form', async () => {
    global.fetch = twoAthletesFetch({ posts: [] });
    await act(async () => { render(<InterventionReviewPage />); });
    await screen.findAllByText('First Athlete');
    await typeReviewForFirst();
    await act(async () => {
      fireEvent.click(within(itemOf('First Athlete')).getByRole('button', { name: 'Cancel' }));
    });
    await act(async () => {
      fireEvent.click(within(itemOf('First Athlete')).getByRole('button', { name: 'Review outcome' }));
    });
    expect((screen.getByLabelText('What happened, in your words (required)') as HTMLTextAreaElement).value).toBe('');
  });

  test('WRONGREC-1 an evidence link typed for one athlete is not linked on the next', async () => {
    const capture = { posts: [] as Array<Record<string, unknown>> };
    global.fetch = twoAthletesFetch(capture);
    await act(async () => { render(<InterventionReviewPage />); });
    await screen.findAllByText('First Athlete');
    await act(async () => {
      fireEvent.click(within(itemOf('First Athlete')).getByRole('button', { name: 'Link evidence' }));
    });
    await act(async () => {
      fireEvent.change(recordSelect(), { target: { value: 'att-12' } });
      fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'First athlete note' } });
    });
    await act(async () => {
      fireEvent.click(within(itemOf('Second Athlete')).getByRole('button', { name: 'Link evidence' }));
    });
    expect(recordSelect().value).toBe('');
    expect((screen.getByLabelText('Note') as HTMLInputElement).value).toBe('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Link it' }));
    });
    // An empty source is refused on the page, so nothing is linked at all.
    expect(capture.posts).toHaveLength(0);
  });
});

describe('25B-F5 the record is picked from a list, never typed', () => {
  async function openPicker(answer: (executionId: string) => Promise<Response>, items: unknown[] = [CHAIN_ITEM]) {
    const asked: string[] = [];
    const posts: unknown[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (isPicker(input)) {
        const executionId = new URL(String(input), 'http://localhost').searchParams.get('eligible_for')!;
        asked.push(executionId);
        return answer(executionId);
      }
      if (init?.method === 'POST') posts.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ items }) } as Response;
    }) as unknown as typeof fetch;
    await act(async () => { render(<InterventionReviewPage />); });
    await screen.findAllByText('Decision');
    await click('Link evidence');
    return { asked, posts };
  }
  const optionTexts = () => within(recordSelect()).getAllByRole('option').map((option) => option.textContent);
  const chooseKind = (value: string) => act(async () => {
    fireEvent.change(screen.getByLabelText('Source kind'), { target: { value } });
  });

  test('the list is asked for by execution and shows each record of the kind in words, with no id on screen', async () => {
    const { asked } = await openPicker(async () => pickerAnswer());
    expect(asked).toEqual(['ex-1']);
    expect(recordSelect().tagName).toBe('SELECT');
    expect(optionTexts()).toEqual(['Choose a record', '12 reps, session, August 14, 2026 at 12:00 PM']);
    expect(screen.queryByText(/Showing the newest/)).toBeNull();

    await chooseKind('assessment');
    // A date-only value keeps its own calendar day.
    expect(optionTexts()).toEqual(['Choose a record', '10-m sprint: 2.1 s, August 13, 2026']);
    expect(screen.getByText('Showing the newest 1. Older assessment records are not listed.')).toBeTruthy();

    await chooseKind('readiness');
    expect(optionTexts()[1]).toBe('score 6 (energy), August 12, 2026 at 12:00 PM (inadmissible: readiness method not validated)');

    await chooseKind('film_study');
    expect(optionTexts()).toEqual(['No film study records that can be linked']);
    expect(recordSelect().disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/att-12|assess-4|ready-2/);
  });

  test('changing the kind clears the choice, and linking with nothing chosen sends nothing', async () => {
    const { posts } = await openPicker(async () => pickerAnswer());
    await act(async () => { fireEvent.change(recordSelect(), { target: { value: 'att-12' } }); });
    await chooseKind('assessment');
    await chooseKind('training_attempt');
    expect(recordSelect().value).toBe('');
    await click('Link it');
    expect(posts).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('Choose the record to link.');
  });

  test('a list that does not load says so and can be asked for again', async () => {
    let calls = 0;
    await openPicker(async () => {
      calls += 1;
      return calls === 1 ? ({ ok: false, status: 500, json: async () => ({}) } as Response) : pickerAnswer();
    });
    expect(screen.getByRole('alert').textContent).toContain("This athlete's records could not be loaded.");
    expect(screen.queryByLabelText('Record')).toBeNull();
    await click('Try again');
    expect(optionTexts()).toHaveLength(2);
  });

  test("one athlete's late answer is never offered on another athlete's form", async () => {
    const release: Record<string, (response: Response) => void> = {};
    const other = { ...CHAIN_ITEM, execution: { ...CHAIN_ITEM.execution, execution_id: 'ex-2', athlete_id: 'ath-2' } };
    await openPicker((executionId) => new Promise((resolve) => { release[executionId] = resolve; }), [CHAIN_ITEM, other]);
    expect(optionTexts()).toEqual(['Loading records…']);
    // ex-1's own button is gone while its form is open, so this one is ex-2's.
    await click('Link evidence');
    await act(async () => { release['ex-1'](pickerAnswer()); });
    expect(optionTexts()).toEqual(['Loading records…']);
    await act(async () => { release['ex-2']({ ok: true, json: async () => ({ records: [], more: [] }) } as Response); });
    expect(optionTexts()).toEqual(['No training attempt records that can be linked']);
  });

  test('reopened while the first ask is slow, the newer answer stands and the choice made from it is what is linked', async () => {
    const release: Array<(response: Response) => void> = [];
    const { posts } = await openPicker(() => new Promise((resolve) => { release.push(resolve); }));
    await click('Cancel');
    await click('Link evidence');
    await act(async () => { release[1](pickerAnswer()); });
    await act(async () => { fireEvent.change(recordSelect(), { target: { value: 'att-12' } }); });
    await act(async () => { release[0]({ ok: false, status: 500, json: async () => ({}) } as Response); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(recordSelect().value).toBe('att-12');
    await click('Link it');
    expect(posts).toEqual([expect.objectContaining({ source_id: 'att-12' })]);
  });

  test('a record already linked in the chosen role cannot be picked again in it, only in another', async () => {
    const link = { ...CHAIN_ITEM.evidence[0], evidence_role: 'baseline', source_id: 'att-12' };
    await openPicker(async () => pickerAnswer(), [{ ...CHAIN_ITEM, evidence: [link] }]);
    const option = () => within(recordSelect()).getAllByRole('option')[1] as HTMLOptionElement;
    expect(option().disabled).toBe(true);
    expect(option().textContent).toContain('(already linked in this role)');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Evidence role'), { target: { value: 'retention' } });
    });
    expect(option().disabled).toBe(false);
  });
});
