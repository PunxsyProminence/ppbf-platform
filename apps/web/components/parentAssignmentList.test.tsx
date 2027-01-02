/**
 * @jest-environment jsdom
 */

/**
 * WO-PH-03: the parent hub's Assignments tab, from the coach's real
 * assignments (GET /api/pilot/progression/assignments, family projection).
 *
 *   the list is the selected child's, and a sibling's answer -- late or not --
 *   never shows under this child's name;
 *
 *   active and finished work are split by the persisted status, and work the
 *   coach withdrew is not listed as work to support;
 *
 *   an issued workout keeps its shape: one panel, its blocks, its steps in the
 *   coach's order;
 *
 *   the guardian reads and does not complete (Q1 = B): no completion control,
 *   no percentage, no account id -- except recovery homework (lane REC-1),
 *   which says so and has one Mark done button while it is open;
 *
 *   a read that failed is not an empty list.
 */

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import ParentHub from './ParentHub';

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

function assignment(id: string, name: string, status: string, overrides: Record<string, unknown> = {}) {
  return {
    assignment_id: id,
    gap_id: null,
    athlete_id: 'ath_1',
    drill_id: `drill_${id}`,
    drill_name: name,
    drill_description: `${name}: as written`,
    drill_display_name: name,
    drill_display_description: `${name}: how to do it`,
    drill_category: 'footwork',
    drill_cues: null,
    drill_difficulty: 'beginner',
    rep_count: null,
    duration_minutes: null,
    frequency_per_week: null,
    due_date: null,
    status,
    completion_percentage: status === 'completed' ? 100 : 40,
    assigned_by_name: 'Coach Dee',
    assigned_at: '2026-10-01T12:00:00.000Z',
    created_at: '2026-10-01T12:00:00.000Z',
    ...overrides,
  };
}

const FIRST = {
  items: [
    assignment('a_shadow', 'Shadowboxing rounds', 'assigned', { rep_count: 3, duration_minutes: 9, frequency_per_week: 4, due_date: '2026-10-20' }),
    assignment('a_jab', 'Jab on the line', 'in_progress'),
    assignment('a_rope', 'Rope skipping', 'assigned'),
    assignment('a_guard', 'Guard up drill', 'completed'),
    assignment('a_wall', 'Wall slips', 'incomplete'),
    assignment('a_pulled', 'Withdrawn drill', 'cancelled'),
    // A workout part-way through: step 1 done, step 2 open, step 3 withdrawn.
    assignment('a_m1', 'Mixed one', 'completed'),
    assignment('a_m2', 'Mixed two', 'assigned'),
    assignment('a_m3', 'Mixed three', 'cancelled'),
    // A workout with every step done.
    assignment('a_d1', 'Done one', 'completed'),
    assignment('a_d2', 'Done two', 'incomplete'),
  ],
  // Rope (step 1, warm_up) then Jab (step 2, main), as the coach ordered them.
  workouts: [
    {
      issue_id: 'iss_1',
      athlete_id: 'ath_1',
      template_name: 'Home footwork',
      template_version: 1,
      issued_at: '2026-10-05T12:00:00.000Z',
      issued_by_name: 'Coach Dee',
      steps: [
        { ordinal: 2, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: 'Slow and sharp.', assignment_id: 'a_jab' },
        { ordinal: 1, block: 'warm_up', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_rope' },
      ],
    },
    {
      issue_id: 'iss_mixed',
      athlete_id: 'ath_1',
      template_name: 'Mixed session',
      template_version: 1,
      issued_at: '2026-10-06T12:00:00.000Z',
      issued_by_name: 'Coach Dee',
      steps: [
        { ordinal: 1, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_m1' },
        { ordinal: 2, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_m2' },
        { ordinal: 3, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_m3' },
      ],
    },
    {
      issue_id: 'iss_done',
      athlete_id: 'ath_1',
      template_name: 'Finished session',
      template_version: 1,
      issued_at: '2026-10-07T12:00:00.000Z',
      issued_by_name: 'Coach Dee',
      steps: [
        { ordinal: 1, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_d1' },
        { ordinal: 2, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_d2' },
      ],
    },
  ],
};

const SECOND = {
  items: [{ ...assignment('b_sibling', 'Sibling drill', 'assigned'), athlete_id: 'ath_2' }],
  workouts: [],
};

type Handler = (athleteId: string, init?: RequestInit) => Promise<Response>;

function installFetch(assignments?: Handler): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/athletes/list')) {
      return jsonResponse({
        items: [
          { athlete_id: 'ath_1', full_name: 'First Child' },
          { athlete_id: 'ath_2', full_name: 'Second Child' },
        ],
      });
    }
    if (url.includes('/api/pilot/progression/assignments')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      if (assignments) return assignments(athleteId, init);
      return jsonResponse(athleteId === 'ath_1' ? FIRST : SECOND);
    }
    if (url.includes('/api/pilot/profile/card')) return jsonResponse({ error: 'not in this test' }, false);
    return jsonResponse({ ok: true, items: [], announcements: [], classes: [], registrations: [], attendance: [], card: null });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderAssignments() {
  await act(async () => {
    render(<ParentHub />);
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'First Child' })).toBeInTheDocument());
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Assignments' }));
  });
}

function group(name: string): HTMLElement | null {
  return screen.queryByRole('region', { name });
}

afterEach(() => {
  jest.restoreAllMocks();
  // The hub opens on the child remembered last (src/lib/chosenChild.ts); one
  // test's pick must not choose the next test's opening child.
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('what the coach set, as it stands', () => {
  test('active and finished are split by status, and withdrawn work is not listed', async () => {
    installFetch();
    await renderAssignments();

    const active = await waitFor(() => group('Working on now') as HTMLElement);
    expect(active).toHaveTextContent('Shadowboxing rounds');
    expect(active).toHaveTextContent('Jab on the line');
    expect(active).toHaveTextContent('Rope skipping');
    expect(active).not.toHaveTextContent('Guard up drill');

    const finished = group('Done or closed') as HTMLElement;
    expect(finished).toHaveTextContent('Guard up drill');
    expect(finished).toHaveTextContent('Completed');
    expect(finished).toHaveTextContent('Wall slips');
    expect(finished).toHaveTextContent('Closed, not completed');

    expect(screen.queryByText('Withdrawn drill')).toBeNull();
  });

  test('a card shows the display name and instructions, the coach’s numbers, the due day and who assigned it', async () => {
    installFetch();
    await renderAssignments();

    const card = (await screen.findByText('Shadowboxing rounds')).closest('[data-testid="assignment"]') as HTMLElement;
    expect(card).toHaveTextContent('Shadowboxing rounds: how to do it');
    expect(card).toHaveTextContent('Reps3');
    expect(card).toHaveTextContent('Duration9 min');
    expect(card).toHaveTextContent('Per week4x');
    expect(card).toHaveTextContent('DueOct 20, 2026');
    expect(card).toHaveTextContent('Assigned byCoach Dee');
    expect(card).toHaveTextContent('Assigned');
  });

  // ALGO-IMPROVE slice 14a (#3005, 8299224777): the level as a plain word beside the drill, and nothing else about it.
  test('a drill issued at a level says the level; one that was not says none; a step says only its own', async () => {
    installFetch(async () => jsonResponse({
      items: [
        assignment('a_level', 'Levelled drill', 'assigned', { demand_level: 'C' }), assignment('a_plain', 'Plain drill', 'assigned', { demand_level: null }),
        assignment('a_step', 'Step drill', 'assigned', { demand_level: 'C' }),
      ],
      workouts: [{
        issue_id: 'iss_level', athlete_id: 'ath_1', template_name: 'Short session', template_version: 1, issued_at: '2026-10-05T12:00:00.000Z', issued_by_name: 'Coach Dee',
        steps: [{ ordinal: 1, block: 'main', scale_level: null, contact_level: 'no_contact', coach_note: null, assignment_id: 'a_step' }],
      }],
    }));
    await renderAssignments();
    const cardOf = (name: string) => screen.getByText(name).closest('[data-testid="assignment"]') as HTMLElement;
    await screen.findByText('Levelled drill');
    expect(cardOf('Levelled drill')).toHaveTextContent('Scale: Harder (C)');
    expect(cardOf('Plain drill')).not.toHaveTextContent('Scale');
    const step = screen.getByText('Step drill').closest('[data-testid="issued-workout-step"]') as HTMLElement;
    expect(step).toHaveTextContent('Step drill');
    expect(step).not.toHaveTextContent('Scale');
  });

  test('an issued workout is one panel, its steps in the coach’s order under their blocks', async () => {
    installFetch();
    await renderAssignments();

    await screen.findByText('Home footwork');
    const panel = screen.getByText('Home footwork').closest('[data-testid="issued-workout"]') as HTMLElement;
    expect(panel).toHaveTextContent('Home footwork');
    expect(panel).toHaveTextContent('From: Coach Dee');
    expect(panel).toHaveTextContent('2 steps, in this order');
    const steps = within(panel).getAllByTestId('issued-workout-step').map((step) => step.querySelector('h6')?.textContent);
    expect(steps).toEqual(['Rope skipping', 'Jab on the line']);
    // Block names read as words, in the coach's order.
    expect(panel).toHaveTextContent('warm up');
    expect(panel.textContent ?? '').not.toContain('warm_up');
    expect((panel.textContent ?? '').indexOf('warm up')).toBeLessThan((panel.textContent ?? '').indexOf('main'));
    const labels = within(panel).getAllByTestId('issued-workout-step').map((step) => within(step).getByText(/^Step \d+$/).textContent);
    expect(labels).toEqual(['Step 1', 'Step 2']);
    expect(panel).toHaveTextContent('Note: Slow and sharp.');
    expect(panel).toHaveTextContent(/10\/0?5\/2026/);
  });

  test('a workout part-way through is drawn once, whole, under what is still open, and says a step was withdrawn', async () => {
    installFetch();
    await renderAssignments();
    await screen.findByText('Mixed session');

    expect(screen.getAllByText('Mixed session')).toHaveLength(1);
    const active = group('Working on now') as HTMLElement;
    const panel = within(active).getByText('Mixed session').closest('[data-testid="issued-workout"]') as HTMLElement;
    expect(panel).toHaveTextContent('2 of 3 steps, in this order');
    expect(within(panel).getByText('Mixed one')).toBeInTheDocument();
    expect(within(panel).getByText('Mixed two')).toBeInTheDocument();
    expect(within(panel).queryByText('Mixed three')).toBeNull();
    expect(within(group('Done or closed') as HTMLElement).queryByText('Mixed session')).toBeNull();
  });

  test('a workout with every step done or closed is under "Done or closed"', async () => {
    installFetch();
    await renderAssignments();
    await screen.findByText('Finished session');
    const done = group('Done or closed') as HTMLElement;
    const panel = within(done).getByText('Finished session').closest('[data-testid="issued-workout"]') as HTMLElement;
    expect(panel).toHaveTextContent('2 steps, in this order');
    expect(within(group('Working on now') as HTMLElement).queryByText('Finished session')).toBeNull();
  });

  test('each status is a word and a glyph, never colour alone', async () => {
    installFetch();
    await renderAssignments();
    const card = (await screen.findByText('Jab on the line')).closest('[data-testid="issued-workout-step"]') as HTMLElement;
    const badge = within(card).getByText('In progress');
    expect(badge).toHaveTextContent('◉');
    const closed = within(group('Done or closed') as HTMLElement).getByText('Wall slips').closest('[data-testid="assignment"]') as HTMLElement;
    expect(within(closed).getByText('Closed, not completed')).toHaveTextContent('–');
  });

  test('a zero the coach set is shown; a field the coach left empty is not drawn; the typed name stands in for a missing display name', async () => {
    installFetch(async () => jsonResponse({
      items: [assignment('a_zero', 'Typed name', 'assigned', { drill_display_name: '', drill_display_description: '', rep_count: 0, duration_minutes: null, frequency_per_week: null })],
      workouts: [],
    }));
    await renderAssignments();
    const card = (await screen.findByText('Typed name')).closest('[data-testid="assignment"]') as HTMLElement;
    expect(card).toHaveTextContent('Typed name: as written');
    expect(card).toHaveTextContent('Reps0');
    expect(card.textContent ?? '').not.toMatch(/null|undefined|Duration|Per week/);
  });

  test('asks for the selected child, with the session', async () => {
    const fetchMock = installFetch();
    await renderAssignments();
    await screen.findByText('Shadowboxing rounds');
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('/api/pilot/progression/assignments'));
    expect(String(call?.[0])).toContain('/api/pilot/progression/assignments?athlete_id=ath_1');
    expect((call?.[1] as RequestInit).credentials).toBe('include');
  });

  test('read-only: no completion control, no percentage, no account id', async () => {
    installFetch();
    await renderAssignments();
    await screen.findByText('Shadowboxing rounds');

    const tab = group('Working on now')?.parentElement as HTMLElement;
    expect(within(tab).queryByRole('checkbox')).toBeNull();
    expect(within(tab).queryByRole('button', { name: /complete|done|mark/i })).toBeNull();
    expect(tab.textContent ?? '').not.toMatch(/\d+\s*%/);
    expect(tab.textContent ?? '').not.toMatch(/acct_|account/i);
  });

  test('links to the full progression record, by the door name (FAM-18)', async () => {
    installFetch();
    await renderAssignments();
    await screen.findByText('Shadowboxing rounds');
    expect(screen.getByRole('link', { name: 'Open Progress Visibility' })).toHaveAttribute('href', '/parent/progression-visibility');
  });
});

describe('the child on screen', () => {
  test('only the selected child’s assignments, and switching moves the list', async () => {
    installFetch();
    await renderAssignments();
    await screen.findByText('Shadowboxing rounds');
    expect(screen.queryByText('Sibling drill')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    await screen.findByText('Sibling drill');
    expect(screen.queryByText('Shadowboxing rounds')).toBeNull();
  });

  test('the child left behind’s list is not shown while the new read is open, and its late answer is ignored', async () => {
    let releaseFirst: (() => void) | null = null;
    let releaseSecond: (() => void) | null = null;
    let firstCalls = 0;
    installFetch((athleteId) => {
      if (athleteId === 'ath_1') {
        firstCalls += 1;
        // The first read answers at once; a later one for ath_1 never does.
        if (firstCalls === 1) return Promise.resolve(jsonResponse(FIRST));
      }
      return new Promise<Response>((resolve) => {
        if (athleteId === 'ath_2') releaseSecond = () => resolve(jsonResponse(SECOND));
        else releaseFirst = () => resolve(jsonResponse(FIRST));
      });
    });
    await renderAssignments();
    await screen.findByText('Shadowboxing rounds');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    // New read open: neither child's list.
    expect(screen.queryByText('Shadowboxing rounds')).toBeNull();
    expect(screen.getByText('Reading the assignments...')).toBeInTheDocument();

    // Back to the first child and straight on to the second again: the
    // second read for ath_1 is left hanging, then answers late.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'First Child' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    // The second child's answer lands first, then the first child's late one:
    // the late one must neither show nor wipe the list on screen.
    await act(async () => {
      (releaseSecond as (() => void) | null)?.();
    });
    await screen.findByText('Sibling drill');
    await act(async () => {
      (releaseFirst as (() => void) | null)?.();
    });
    expect(screen.queryByText('Shadowboxing rounds')).toBeNull();
    expect(screen.getByText('Sibling drill')).toBeInTheDocument();
  });
});

// RECOVERY HOMEWORK (lane REC-1, CAP-L-008; Overwatch GO on PR #2485). Work
// the coach set against a Recovery need says so, and while it is open the
// family can mark it done: one POST with the assignment and the child, nothing
// else, then the list is read again so the status shown is the server's.
describe('recovery homework: the family sees it and marks it done', () => {
  const RECOVERY = {
    items: [
      assignment('a_breathe', 'Breathing walk', 'assigned', { is_recovery: true, frequency_per_week: 2 }),
      assignment('a_stretch', 'Easy stretch', 'completed', { is_recovery: true }),
      assignment('a_jab', 'Jab on the line', 'assigned', { is_recovery: false }),
      assignment('a_plain', 'Plain drill', 'in_progress'),
    ],
    workouts: [],
  };

  function installRecoveryFetch(post: (init?: RequestInit) => Promise<Response>, reads: unknown[] = [RECOVERY]): jest.Mock {
    let read = 0;
    const base = installFetch(async () => jsonResponse(reads[Math.min(read++, reads.length - 1)]));
    const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/progression/completions')) return post(init);
      return base(input, init);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function card(name: string): HTMLElement {
    return screen.getByText(name).closest('[data-testid="assignment"]') as HTMLElement;
  }

  test('recovery work says so; Mark done is drawn only on open recovery work', async () => {
    installRecoveryFetch(async () => jsonResponse({}, false));
    await renderAssignments();
    await screen.findByText('Breathing walk');

    expect(within(card('Breathing walk')).getByText('Recovery homework')).toBeInTheDocument();
    expect(within(card('Breathing walk')).getByRole('button', { name: 'Mark done: Breathing walk' })).toBeInTheDocument();
    // Done recovery work still says what it was, and has nothing to press.
    expect(within(card('Easy stretch')).getByText('Recovery homework')).toBeInTheDocument();
    expect(within(card('Easy stretch')).queryByRole('button')).toBeNull();
    // Other work, said not to be recovery or saying nothing, stays read-only.
    for (const name of ['Jab on the line', 'Plain drill']) {
      expect(within(card(name)).queryByText('Recovery homework')).toBeNull();
      expect(within(card(name)).queryByRole('button')).toBeNull();
    }
    expect(screen.getAllByRole('button', { name: /^Mark done/ })).toHaveLength(1);
  });

  test('Mark done sends the assignment and the child and nothing else, then reads the list again', async () => {
    const posted: unknown[] = [];
    const fetchMock = installRecoveryFetch(
      async (init) => {
        posted.push(JSON.parse(String(init?.body)));
        expect(init?.method).toBe('POST');
        expect(init?.credentials).toBe('include');
        return jsonResponse({ completion_id: 'c1', verification_status: 'pending' });
      },
      [RECOVERY, { ...RECOVERY, items: RECOVERY.items.map((item) => (item.assignment_id === 'a_breathe' ? { ...item, status: 'in_progress' } : item)) }],
    );
    await renderAssignments();
    await screen.findByText('Breathing walk');
    const readsBefore = fetchMock.mock.calls.filter(([url]) => String(url).includes('/progression/assignments')).length;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Breathing walk' }));
    });

    await screen.findByText('Marked done once. Your coach will see it.');
    expect(posted).toEqual([{ assignment_id: 'a_breathe', athlete_id: 'ath_1' }]);
    await waitFor(() => {
      const readsAfter = fetchMock.mock.calls.filter(([url]) => String(url).includes('/progression/assignments')).length;
      expect(readsAfter).toBe(readsBefore + 1);
    });
    expect(within(card('Breathing walk')).getByText('In progress')).toBeInTheDocument();
  });

  const reads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url]) => String(url).includes('/progression/assignments')).length;
  const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body } as unknown as Response);

  test("a refusal shows the server's own sentence, never \"try again\", and the list is read again", async () => {
    const withdrawn = { ...RECOVERY, items: RECOVERY.items.map((item) => (item.assignment_id === 'a_breathe' ? { ...item, status: 'cancelled' } : item)) };
    const fetchMock = installRecoveryFetch(
      async () => answer(409, { error: 'This work was cancelled, so a new completion cannot be logged against it.', code: 'ASSIGNMENT_CANCELLED' }),
      [RECOVERY, withdrawn],
    );
    await renderAssignments();
    await screen.findByText('Breathing walk');
    const before = reads(fetchMock);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Breathing walk' }));
    });

    await waitFor(() => expect(reads(fetchMock)).toBe(before + 1));
    // The withdrawn work is gone from the list, and with it the button.
    await waitFor(() => expect(screen.queryByText('Breathing walk')).toBeNull());
    expect(screen.queryByRole('button', { name: /^Mark done/ })).toBeNull();
    expect(screen.queryByText(/Try again/)).toBeNull();
    expect(screen.queryByText('Marked done once. Your coach will see it.')).toBeNull();
  });

  test('a refusal with no readable sentence says to ask the coach, on the card that was ticked', async () => {
    installRecoveryFetch(async () => answer(403, null));
    await renderAssignments();
    await screen.findByText('Breathing walk');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Breathing walk' }));
    });
    expect(await within(card('Breathing walk')).findByText('Not saved. Ask the coach about this one.')).toBeInTheDocument();
  });

  test('a tick that got no answer, or a server fault, says to try again and changes nothing on screen', async () => {
    for (const post of [async () => answer(500, { error: 'Internal server error' }), async () => { throw new TypeError('offline'); }]) {
      const fetchMock = installRecoveryFetch(post as () => Promise<Response>);
      const view = await (async () => { await renderAssignments(); return screen; })();
      await view.findByText('Breathing walk');
      const before = reads(fetchMock);
      await act(async () => {
        fireEvent.click(view.getByRole('button', { name: 'Mark done: Breathing walk' }));
      });
      await view.findByText('Could not mark this done. Try again.');
      expect(view.queryByText('Marked done once. Your coach will see it.')).toBeNull();
      expect(within(card('Breathing walk')).getByText('Assigned')).toBeInTheDocument();
      expect(reads(fetchMock)).toBe(before);
      cleanup();
    }
  });

  test('a second tap while the first is saving sends nothing, and two cards keep their own answers', async () => {
    const TWO = {
      items: [
        assignment('a_breathe', 'Breathing walk', 'assigned', { is_recovery: true, frequency_per_week: 3 }),
        assignment('a_roll', 'Foam roll', 'assigned', { is_recovery: true, frequency_per_week: 3 }),
      ],
      workouts: [],
    };
    const pending: Array<{ id: string; resolve: (response: Response) => void }> = [];
    installRecoveryFetch(
      (init) => new Promise<Response>((resolve) => {
        pending.push({ id: (JSON.parse(String(init?.body)) as { assignment_id: string }).assignment_id, resolve });
      }),
      [TWO],
    );
    await renderAssignments();
    await screen.findByText('Breathing walk');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Breathing walk' }));
    });
    const first = screen.getByRole('button', { name: 'Mark done: Breathing walk' });
    expect(first).toBeDisabled();
    await act(async () => {
      fireEvent.click(first);
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Foam roll' }));
    });
    expect(pending.map((entry) => entry.id)).toEqual(['a_breathe', 'a_roll']);

    // Foam roll answers first and is refused; Breathing walk is still saving.
    await act(async () => {
      pending[1].resolve(answer(403, { error: 'Only recovery homework can be marked done from home.' }));
    });
    expect(await within(card('Foam roll')).findByText('Only recovery homework can be marked done from home.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark done: Breathing walk' })).toBeDisabled();

    await act(async () => {
      pending[0].resolve(answer(201, { completion_id: 'c1' }));
    });
    expect(await within(card('Breathing walk')).findByText('Marked done once. Your coach will see it.')).toBeInTheDocument();
    expect(within(card('Foam roll')).getByText('Only recovery homework can be marked done from home.')).toBeInTheDocument();
  });

  test("an answer that arrives after the family switched child is not drawn under the other child", async () => {
    const SIBLING = { items: [{ ...assignment('b_breathe', 'Sibling breathing', 'assigned', { is_recovery: true }), athlete_id: 'ath_2' }], workouts: [] };
    const releases: Array<(response: Response) => void> = [];
    const base = installFetch(async (athleteId) => jsonResponse(athleteId === 'ath_1' ? RECOVERY : SIBLING));
    global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/progression/completions')) {
        return new Promise<Response>((resolve) => { releases.push(resolve); });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await renderAssignments();
    await screen.findByText('Breathing walk');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Breathing walk' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Second Child' }));
    });
    await screen.findByText('Sibling breathing');
    // The second child's own tick is saving when the first child's answer lands.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Sibling breathing' }));
    });
    expect(screen.getByRole('button', { name: 'Mark done: Sibling breathing' })).toBeDisabled();
    await act(async () => {
      releases[0](answer(201, { completion_id: 'c1' }));
    });
    // The late answer neither shows here nor clears this child's saving state.
    expect(screen.queryByText('Marked done once. Your coach will see it.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark done: Sibling breathing' })).toBeDisabled();
    await act(async () => {
      releases[1](answer(201, { completion_id: 'c2' }));
    });
    expect(await within(card('Sibling breathing')).findByText('Marked done once. Your coach will see it.')).toBeInTheDocument();
  });
});

// LIFE-SKILL HOMEWORK (lane LIFE-1, CAP-L-009; Overwatch GO on PR #2487). Work
// the coach set against a Life skill need says so, and while it is open the
// family can mark it done, exactly as recovery homework.
describe('life-skill homework: the family sees it and marks it done', () => {
  const LIFE = {
    items: [
      assignment('a_reset', 'Reset breath', 'in_progress', { is_life_skill: true, is_recovery: false, frequency_per_week: 3 }),
      assignment('a_ready', 'Ready stance at the desk', 'completed', { is_life_skill: true, is_recovery: false }),
      assignment('a_breathe', 'Breathing walk', 'assigned', { is_recovery: true, is_life_skill: false }),
      assignment('a_jab', 'Jab on the line', 'assigned', { is_recovery: false, is_life_skill: false }),
      assignment('a_odd', 'Odd drill', 'assigned', { is_life_skill: 'true' }),
    ],
    workouts: [],
  };

  function installLifeFetch(post: (init?: RequestInit) => Promise<Response>): jest.Mock {
    const base = installFetch(async () => jsonResponse(LIFE));
    const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/progression/completions')) return post(init);
      return base(input, init);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function card(name: string): HTMLElement {
    return screen.getByText(name).closest('[data-testid="assignment"]') as HTMLElement;
  }

  test('life-skill work says so; Mark done is drawn only on open recovery or life-skill work', async () => {
    installLifeFetch(async () => jsonResponse({}, false));
    await renderAssignments();
    await screen.findByText('Reset breath');

    expect(within(card('Reset breath')).getByTestId('life-skill-homework').textContent).toBe('Life-skill homework');
    expect(within(card('Reset breath')).queryByText('Recovery homework')).toBeNull();
    expect(within(card('Reset breath')).getByRole('button', { name: 'Mark done: Reset breath' })).toBeInTheDocument();
    // Done life-skill work still says what it was, and has nothing to press.
    expect(within(card('Ready stance at the desk')).getByText('Life-skill homework')).toBeInTheDocument();
    expect(within(card('Ready stance at the desk')).queryByRole('button')).toBeNull();
    // Recovery work keeps its own words.
    expect(within(card('Breathing walk')).getByText('Recovery homework')).toBeInTheDocument();
    expect(within(card('Breathing walk')).queryByText('Life-skill homework')).toBeNull();
    // Other work, and a row that does not say true, stays read-only.
    for (const name of ['Jab on the line', 'Odd drill']) {
      expect(within(card(name)).queryByText(/homework/)).toBeNull();
      expect(within(card(name)).queryByRole('button')).toBeNull();
    }
    expect(screen.getAllByRole('button', { name: /^Mark done/ })).toHaveLength(2);
  });

  test('Mark done on life-skill work sends the assignment and the child and nothing else', async () => {
    const posted: unknown[] = [];
    installLifeFetch(async (init) => {
      posted.push(JSON.parse(String(init?.body)));
      return jsonResponse({ completion_id: 'c2', verification_status: 'pending' });
    });
    await renderAssignments();
    await screen.findByText('Reset breath');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done: Reset breath' }));
    });
    expect(await within(card('Reset breath')).findByText('Marked done once. Your coach will see it.')).toBeInTheDocument();
    expect(posted).toEqual([{ assignment_id: 'a_reset', athlete_id: 'ath_1' }]);
  });

});

describe('a read that did not answer', () => {
  test('a refused read is Unavailable, never "no assignments"', async () => {
    installFetch(async () => jsonResponse({ error: 'Forbidden' }, false));
    await renderAssignments();
    await screen.findByText('Unavailable - the assignments could not be read. This is not an empty list.');
    expect(screen.queryByText('No assignments from the coach right now.')).toBeNull();
  });

  test('an assignment with a status outside the five makes the answer unreadable, not an empty list', async () => {
    installFetch(async () => jsonResponse({ items: [assignment('a_odd', 'Odd drill', 'archived')], workouts: [] }));
    await renderAssignments();
    await screen.findByText('Unavailable - the assignments could not be read. This is not an empty list.');
  });

  test('workouts that cannot be read make the list unreadable, not loose drills', async () => {
    installFetch(async () => jsonResponse({ items: FIRST.items, workouts: [{ issue_id: 'iss_1' }] }));
    await renderAssignments();
    await screen.findByText('Unavailable - the assignments could not be read. This is not an empty list.');
    expect(screen.queryByText('Jab on the line')).toBeNull();
  });

  test('a real empty list says so, and so does a list of only withdrawn work', async () => {
    installFetch(async () => jsonResponse({ items: [assignment('a_pulled', 'Withdrawn drill', 'cancelled')], workouts: [] }));
    await renderAssignments();
    await screen.findByText('No assignments from the coach right now.');
  });

  test('the placeholder is gone', async () => {
    installFetch();
    const { container } = render(<ParentHub />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'First Child' })).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Assignments' }));
    });
    expect(container.textContent).not.toContain('there is no backend feed for home assignments');
    expect(container.textContent).not.toContain('Upload evidence if requested');
  });
});

// useTabParam keeps the open tab in the address (lane AS4-4D4E, AS-4 part 4e),
// and jsdom keeps the address from one test to the next, so each test starts
// from a clean one.
afterEach(() => {
  window.history.replaceState(null, '', '/');
});
