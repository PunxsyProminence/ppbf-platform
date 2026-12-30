/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CalibrationAdjudicationPage from './page';

/**
 * THE ADJUDICATION DESK.
 *
 * What these cases are for: this is the only screen in the platform that
 * writes a durable statement about two coaches' work, so the things it must
 * NOT do are as load-bearing as the things it must. It must not send a claim
 * about WHICH two readings were weighed, must not offer a control that edits
 * or deletes either reading, must not invent an agreement figure, and must
 * show the server's own refusal rather than a house-style substitute for it.
 */

const searchParams = new URLSearchParams('calibration_clip_id=clip-1');

jest.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
  // ONE object at module scope, returned every render. A useRouter mock that
  // returns a fresh object per render closes an infinite loop with any
  // component that subscribes to the role-session store, and the suite hangs
  // with no failing assertion and no timeout.
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function eventOf(overrides: Record<string, unknown> = {}) {
  return {
    event_id: 'evt-a1',
    event_class: 'punch',
    actor_track: 'red',
    start_ms: 1_000,
    end_ms: 1_400,
    punch_type: 'lead_straight',
    defense_type: null,
    visibility: 'clear',
    certainty: 'clear',
    ...overrides,
  };
}

const DESK = {
  ok: true,
  clip: {
    calibration_clip_id: 'clip-1',
    clip_code: 'C-01',
    start_ms: 12_000,
    end_ms: 18_000,
    primary_sampling_reason: 'occlusion',
  },
  sets: {
    a: {
      annotation_set_id: 'set-a',
      annotator_account_id: 'coach-a',
      ontology_version: 'boxing-ontology-0.1',
      status: 'submitted',
    },
    b: {
      annotation_set_id: 'set-b',
      annotator_account_id: 'coach-b',
      ontology_version: 'boxing-ontology-0.1',
      status: 'submitted',
    },
  },
  events: {
    a: [eventOf(), eventOf({ event_id: 'evt-a2', start_ms: 3_000, end_ms: 3_200 })],
    b: [eventOf({ event_id: 'evt-b1', punch_type: 'rear_hook' })],
  },
  adjudications: [
    {
      adjudication_id: 'adj-1',
      annotation_set_id_a: 'set-a',
      annotation_set_id_b: 'set-b',
      source_event_id_a: 'evt-a2',
      source_event_id_b: null,
      revision: 1,
      resolution_type: 'unresolvable',
      missed_event_verdict: 'unresolvable',
      adjudicator_account_id: 'admin-1',
      adjudicated_at: '2026-08-29T00:00:00.000Z',
      notes: null,
      fields: [
        {
          adjudicated_field_id: 'f-1',
          field_name: 'punch_type',
          disagreement_category: 'PUNCH_TYPE',
          resolved_from: 'adjudicator',
          resolved_value: null,
          unresolved: true,
        },
      ],
    },
  ],
  vocabularies: {
    resolution_types: [
      'agreement', 'accept_a', 'accept_b', 'new_adjudicated_value', 'unresolvable',
    ],
    missed_event_verdicts: [
      'a_event_real', 'b_event_real', 'both_distinct', 'neither_valid', 'unresolvable',
    ],
    resolved_from_sources: ['annotator_a', 'annotator_b', 'adjudicator'],
    disagreement_categories: ['EVENT_MISSED', 'PUNCH_TYPE', 'TARGET', 'OTHER'],
  },
};

function respondWith(body: unknown, ok = true, status = 200) {
  return Promise.resolve({
    ok,
    status,
    json: async () => body,
  } as Response);
}

const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

describe('what the desk shows', () => {
  test('both readings, and what has already been settled', async () => {
    fetchMock.mockImplementation(() => respondWith(DESK));

    render(<CalibrationAdjudicationPage />);

    expect(await screen.findByText('Clip C-01')).toBeInTheDocument();
    expect(screen.getByText('Coach A marked')).toBeInTheDocument();
    expect(screen.getByText('Coach B marked')).toBeInTheDocument();

    const settled = screen.getByText('Already settled on this clip').closest('table');
    expect(settled).not.toBeNull();
    expect(within(settled as HTMLElement).getByText(/nothing from B/)).toBeInTheDocument();
    expect(within(settled as HTMLElement).getByText(/punch_type: not settled/))
      .toBeInTheDocument();
  });

  test('the vocabularies rendered are the ones the server sent, not a local copy', async () => {
    /* The page cannot import them -- adjudication.ts imports ./db and would
     * drag the Postgres driver into the browser bundle -- so the route serves
     * them. This case is what makes that real: a payload carrying a shortened
     * vocabulary renders exactly that vocabulary, so a hardcoded <option> list
     * in the page would fail here. */
    fetchMock.mockImplementation(() => respondWith({
      ...DESK,
      vocabularies: {
        ...DESK.vocabularies,
        resolution_types: ['only_this_one'],
      },
    }));

    render(<CalibrationAdjudicationPage />);

    const select = await screen.findByLabelText('What was concluded');
    const options = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose an outcome', 'only_this_one']);
    // And none of the real vocabulary leaked in from a copy in this file.
    expect(options).not.toContain('accept_a');
  });

  test("a refusal is shown in the server's own words, in warning and not the safeguarding red", async () => {
    fetchMock.mockImplementation(() => respondWith(
      { error: 'Forbidden: this clip is not ready for adjudication -- an annotation set on it has not been submitted' },
      false,
      403,
    ));

    render(<CalibrationAdjudicationPage />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('not ready for adjudication');
    expect(alert).toHaveClass('alert--warning');
    expect(alert).not.toHaveClass('alert--critical');
    // Nothing about either reading rendered behind the refusal.
    expect(screen.queryByText('Coach A marked')).not.toBeInTheDocument();
    expect(screen.queryByText('Record a decision')).not.toBeInTheDocument();
  });

  test('no agreement figure, score or ranking appears anywhere on the screen', async () => {
    /* Counting how often a reviewer sided with one coach is an accuracy figure
     * by another name. comparison.ts refuses to compute one and this screen
     * must not manufacture it from the settled list either. */
    fetchMock.mockImplementation(() => respondWith(DESK));

    const { container } = render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    const text = (container.textContent ?? '').toLowerCase();
    for (const forbidden of ['score', 'accuracy', 'kappa', 'agreement rate', 'percent', 'ranking']) {
      expect(text).not.toContain(forbidden);
    }
  });

  test('there is no control that edits or deletes either coach\'s reading', async () => {
    // The two annotations are the measurement and are frozen by trigger after
    // submission. A button that appeared to change one would either do nothing
    // or do something nobody agreed to.
    fetchMock.mockImplementation(() => respondWith(DESK));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    const labels = screen.getAllByRole('button').map((b) => (b.textContent ?? '').toLowerCase());
    for (const label of labels) {
      expect(label).not.toMatch(/edit|delete|remove this mark|correct/);
    }
  });
});

describe('what the desk sends', () => {
  test('the decision carries no claim about which two readings were weighed', async () => {
    /* THE CASE THIS SCREEN'S HALF OF THE GATE RESTS ON. The server derives the
     * two annotation set ids, the adjudicator, the vocabulary version and the
     * row's primary key from what the blinding gate returned. A page that sent
     * any of them would be making a claim it has no standing to make, and a
     * later server change that started trusting the body would have nothing
     * red to warn it. */
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ ok: true, adjudication: { adjudication_id: 'adj-new' }, fields: [] })
        : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a1' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    });

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    const sent = JSON.parse((postCall?.[1] as RequestInit).body as string);

    expect(sent.calibration_clip_id).toBe('clip-1');
    expect(sent.source_event_id_a).toBe('evt-a1');
    expect(sent.resolution_type).toBe('accept_a');

    expect(sent).not.toHaveProperty('annotation_set_id_a');
    expect(sent).not.toHaveProperty('annotation_set_id_b');
    expect(sent).not.toHaveProperty('adjudicator_account_id');
    expect(sent).not.toHaveProperty('ontology_version');
    expect(sent).not.toHaveProperty('adjudication_id');
  });

  test('a side nobody picked is sent as blank, not as an invented id', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ ok: true, adjudication: { adjudication_id: 'adj-new' }, fields: [] })
        : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a1' } });
    fireEvent.click(screen.getByText('Record this decision'));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    });
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    const sent = JSON.parse((postCall?.[1] as RequestInit).body as string);

    // The server turns '' into "this annotator recorded nothing here". The
    // page never substitutes an id of its own for an unmade choice.
    expect(sent.source_event_id_b).toBe('');
    expect(sent.missed_event_verdict).toBe('');
  });

  test('an unresolved field is sent carrying no value', async () => {
    // The module refuses an unresolved field that carries a value, so a
    // control left holding text would be a 400 the reviewer cannot act on.
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ ok: true, adjudication: { adjudication_id: 'adj-new' }, fields: [] })
        : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    fireEvent.click(screen.getByText('Add a field decision'));
    fireEvent.change(screen.getByLabelText('Field'), { target: { value: 'punch_type' } });
    fireEvent.change(screen.getByLabelText('Accepted value'), { target: { value: 'lead_hook' } });
    fireEvent.click(screen.getByLabelText('This field cannot be settled from the footage'));
    fireEvent.click(screen.getByText('Record this decision'));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    });
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    const sent = JSON.parse((postCall?.[1] as RequestInit).body as string);

    expect(sent.fields).toHaveLength(1);
    expect(sent.fields[0].unresolved).toBe(true);
    expect(sent.fields[0].resolved_value).toBe('');
  });

  test("a refused decision shows the server's reason and records nothing", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith(
          { error: 'Missing fields: a new_adjudicated_value resolution must record the value the adjudicator supplied' },
          false,
          400,
        )
        : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    fireEvent.change(screen.getByLabelText('What was concluded'), {
      target: { value: 'new_adjudicated_value' },
    });
    fireEvent.click(screen.getByText('Record this decision'));

    const alert = await screen.findByText(/must record the value the adjudicator supplied/);
    expect(alert).toBeInTheDocument();
    expect(screen.queryByText(/is on the record/)).not.toBeInTheDocument();
  });

  test('a decision that went out and was never answered is not called "Not recorded": it may be on the record', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'agreement' } });
    fireEvent.click(screen.getByText('Record this decision'));

    expect(await screen.findByText(/^It is not known whether this decision was recorded\./)).toBeInTheDocument();
    expect(screen.getByText('Not known')).toBeInTheDocument();
    expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
    expect(screen.queryByText(/is on the record/)).not.toBeInTheDocument();
  });

  test('and a refusal after it is a refusal again: "Not recorded", in the server\'s words', async () => {
    let post = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return respondWith(DESK);
      post += 1;
      return post === 1 ? Promise.reject(new TypeError('Failed to fetch')) : respondWith({ error: 'Not this one.' }, false, 400);
    });

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'agreement' } });
    fireEvent.click(screen.getByText('Record this decision'));
    expect(await screen.findByText('Not known')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Record this decision'));
    expect(await screen.findByText('Not this one.')).toBeInTheDocument();
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    expect(screen.queryByText('Not known')).not.toBeInTheDocument();
  });

  test('a recorded decision is confirmed by id and the clip is re-read', async () => {
    // Re-read rather than patched in locally: the settled list must show what
    // the server actually holds, not the page's optimistic idea of it.
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ ok: true, adjudication: { adjudication_id: 'adj-new' }, fields: [] })
        : respondWith(DESK)
    ));

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    const readsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;

    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'agreement' } });
    fireEvent.click(screen.getByText('Record this decision'));

    expect(await screen.findByText(/adj-new is on the record/)).toBeInTheDocument();
    await waitFor(() => {
      const readsAfter = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
      expect(readsAfter).toBeGreaterThan(readsBefore);
    });
  });
});

describe('which two readings, when there are more than two', () => {
  const THREE = {
    ok: true,
    clip: DESK.clip,
    pair_selection_required: true,
    candidate_sets: [
      { annotation_set_id: 'set-a', annotator_account_id: 'coach-a' },
      { annotation_set_id: 'set-b', annotator_account_id: 'coach-b' },
      { annotation_set_id: 'set-c', annotator_account_id: 'coach-c' },
    ],
  };

  test('the desk asks, offers every pair, and shows no readings', async () => {
    /* OD-2026-08-29-003. This clip used to be refused outright. Every pair is
     * offered and none is defaulted -- a "first two" shortcut is how row order
     * quietly becomes the study's answer. */
    fetchMock.mockImplementation(() => respondWith(THREE));

    render(<CalibrationAdjudicationPage />);

    const panel = await screen.findByTestId('pair-selection');
    const links = within(panel).getAllByRole('link');
    expect(links).toHaveLength(3);

    const hrefs = links.map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((h) => h.includes('set_a=set-a') && h.includes('set_b=set-b'))).toBe(true);
    expect(hrefs.some((h) => h.includes('set_a=set-a') && h.includes('set_b=set-c'))).toBe(true);
    expect(hrefs.some((h) => h.includes('set_a=set-b') && h.includes('set_b=set-c'))).toBe(true);
    hrefs.forEach((h) => expect(h).toContain('calibration_clip_id=clip-1'));

    // No reading is on the page: the gate hands none over until a pair exists.
    expect(within(panel).queryByRole('table')).toBeNull();
  });

  test('asking does not spend the safeguarding red', async () => {
    fetchMock.mockImplementation(() => respondWith(THREE));

    render(<CalibrationAdjudicationPage />);

    const panel = await screen.findByTestId('pair-selection');
    expect(panel.querySelector('.alert--warning')).not.toBeNull();
    expect(panel.querySelector('.alert--critical')).toBeNull();
  });

  test('two readings: no chooser, because there is nothing to choose', async () => {
    fetchMock.mockImplementation(() => respondWith(DESK));

    render(<CalibrationAdjudicationPage />);

    await screen.findByText('Coach A marked');
    expect(screen.queryByTestId('pair-selection')).not.toBeInTheDocument();
  });
});

/* OD-2026-08-29-005. A second decision about the same pair of marks is a
 * correction. Two things this screen owes that ruling: it says which answer is
 * current, and it tells the server which answer the administrator was looking
 * at, so a decision made on a view that went stale is refused instead of
 * silently replacing an answer nobody read.
 *
 * jsdom only. Nothing here establishes how the Revision cell reads on a gym
 * tablet. */
describe('corrections: which answer is current, and which one was reviewed', () => {
  const CORRECTED = {
    ...DESK,
    adjudications: [
      DESK.adjudications[0],
      {
        ...DESK.adjudications[0],
        adjudication_id: 'adj-2',
        revision: 2,
        resolution_type: 'accept_a',
        missed_event_verdict: 'a_event_real',
        fields: [],
      },
      // Another pair of readings on the same clip, at a higher revision. The
      // GET is clip-wide; this row must not be taken for this desk's.
      {
        ...DESK.adjudications[0],
        adjudication_id: 'adj-other-pair',
        annotation_set_id_b: 'set-c',
        revision: 7,
        fields: [],
      },
    ],
  };

  function deskThatRecords(desk: unknown = CORRECTED) {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ ok: true, adjudication: { adjudication_id: 'adj-new' }, fields: [] })
        : respondWith(desk)
    ));
  }

  async function sentBody() {
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    });
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    return JSON.parse((postCall?.[1] as RequestInit).body as string);
  }

  test('each settled row says its revision and whether it still stands', async () => {
    deskThatRecords();
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    expect(screen.getByText('1 · superseded')).toBeInTheDocument();
    expect(screen.getByText('2 · current')).toBeInTheDocument();
    // The other pair's only row is the current answer to ITS disagreement,
    // and the row says it is between other readings, so two "current" rows
    // are not read as two answers to one question.
    const otherPair = screen.getByText('7 · current').closest('tr');
    expect(otherPair).toHaveTextContent('(between another pair of readings)');
    expect(screen.getByText('2 · current').closest('tr'))
      .not.toHaveTextContent('between another pair of readings');
  });

  test('the screen no longer says nothing marks a decision as superseding another', async () => {
    deskThatRecords();
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    expect(screen.queryByText(/nothing here marks either as superseding/)).not.toBeInTheDocument();
    expect(screen.getByText(/is a correction: it becomes the current answer/)).toBeInTheDocument();
  });

  test('correcting a settled disagreement sends the highest revision shown for THOSE marks', async () => {
    deskThatRecords();
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    // evt-a2 against nothing from B: revisions 1 and 2 are on screen.
    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a2' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    const sent = await sentBody();
    expect(sent.expected_current_revision).toBe(2);
    // The page says what was reviewed. It never names the revision to write.
    expect(sent).not.toHaveProperty('revision');
  });

  test('a disagreement with nothing shown about it is sent as 0', async () => {
    deskThatRecords();
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    // evt-a1 against evt-b1: nothing in the settled list is about these marks,
    // though the same clip carries revisions 2 and 7 about others.
    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a1' } });
    fireEvent.change(screen.getByLabelText("Coach B's mark"), { target: { value: 'evt-b1' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    expect((await sentBody()).expected_current_revision).toBe(0);
  });

  test('a mark against "nothing" is not the same disagreement as that mark against another mark', async () => {
    deskThatRecords();
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    // evt-a2 has answers only against nothing from B. Against evt-b1 it is new.
    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a2' } });
    fireEvent.change(screen.getByLabelText("Coach B's mark"), { target: { value: 'evt-b1' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    expect((await sentBody()).expected_current_revision).toBe(0);
  });

  test("being told somebody answered first is shown in the server's words, and nothing is confirmed", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith(
          {
            error: 'Someone corrected this adjudication while you were deciding. Reload and review their answer before replacing it.',
            code: 'CALIBRATION_ADJUDICATION_SUPERSEDED',
          },
          false,
          409,
        )
        : respondWith(CORRECTED)
    ));
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');

    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a2' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    expect(
      await screen.findByText(/Someone corrected this adjudication while you were deciding/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/is on the record/)).not.toBeInTheDocument();
  });

  test('after that refusal the clip is re-read, so the answer that landed is on screen and is what the next decision reviews', async () => {
    // The desk loads showing revision 1 only. Somebody records revision 2.
    const BEFORE = { ...DESK };
    const AFTER = {
      ...DESK,
      adjudications: [
        DESK.adjudications[0],
        { ...DESK.adjudications[0], adjudication_id: 'adj-theirs', revision: 2, fields: [] },
      ],
    };
    let posts = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        return posts === 1
          ? respondWith(
            {
              error: 'Someone corrected this adjudication while you were deciding. Reload and review their answer before replacing it.',
              code: 'CALIBRATION_ADJUDICATION_SUPERSEDED',
            },
            false,
            409,
          )
          : respondWith({ ok: true, adjudication: { adjudication_id: 'adj-mine' }, fields: [] });
      }
      return respondWith(posts === 0 ? BEFORE : AFTER);
    });

    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');
    expect(screen.getByText('1 · current')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Coach A's mark"), { target: { value: 'evt-a2' } });
    fireEvent.change(screen.getByLabelText('What was concluded'), { target: { value: 'accept_a' } });
    fireEvent.click(screen.getByText('Record this decision'));

    // Their answer appears, the refusal stays, and the form was not cleared.
    expect(await screen.findByText('2 · current')).toBeInTheDocument();
    expect(screen.getByText('1 · superseded')).toBeInTheDocument();
    expect(screen.getByText(/Someone corrected this adjudication/)).toBeInTheDocument();
    expect((screen.getByLabelText("Coach A's mark") as HTMLSelectElement).value).toBe('evt-a2');

    const firstSent = JSON.parse(
      (fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')[0][1] as RequestInit).body as string,
    );
    expect(firstSent.expected_current_revision).toBe(1);

    // Deciding again now reviews revision 2.
    fireEvent.click(screen.getByText('Record this decision'));
    await waitFor(() => expect(posts).toBe(2));
    const secondSent = JSON.parse(
      (fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')[1][1] as RequestInit).body as string,
    );
    expect(secondSent.expected_current_revision).toBe(2);
  });

  test('a refusal for any other reason does not re-read the clip', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (
      init?.method === 'POST'
        ? respondWith({ error: 'Reload the page before recording a decision.', code: 'OTHER' }, false, 400)
        : respondWith(CORRECTED)
    ));
    render(<CalibrationAdjudicationPage />);
    await screen.findByText('Clip C-01');
    const readsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;

    fireEvent.click(screen.getByText('Record this decision'));
    expect(await screen.findByText(/Reload the page before recording a decision/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length).toBe(readsBefore);
  });
});

/* BOA-01 (lane SH): with no clip in the address the page offers the clip
   picker instead of a dead end; nothing about any reading or adjudication is
   asked for until a clip is chosen. */
test('with no clip named it offers the clip picker and reads only the study list', async () => {
  const fetchMock = jest.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, projects: [{ calibration_project_id: 'proj-1', name: 'Jab study' }] }),
  }) as unknown as Response);
  global.fetch = fetchMock as unknown as typeof fetch;
  searchParams.delete('calibration_clip_id');
  try {
    render(<CalibrationAdjudicationPage />);
    expect(screen.getByRole('heading', { name: 'Pick a clip' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Study')).toBeInTheDocument();
    expect(screen.queryByText(/No clip named/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map((call) => String((call as unknown[])[0]))).toEqual([
      expect.stringContaining('/api/pilot/calibration/projects'),
    ]);
  } finally {
    searchParams.set('calibration_clip_id', 'clip-1');
  }
});
