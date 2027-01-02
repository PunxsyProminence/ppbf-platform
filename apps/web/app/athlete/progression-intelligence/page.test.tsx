/**
 * @jest-environment jsdom
 */

// "No progression gaps assigned" is a claim about the athlete's coach, not about
// the network. It must never be shown while the gaps request is still in flight.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { RabbitHoleLessonItem } from '@/components/RabbitHole';
import { wearTheOldLook } from '@/src/testing/openDrawers';
import AthleteProgressionIntelligencePage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';
/** One drill's card: a leather panel in the old look, a bag in the new. */
const CARD = '.mat-leather, [data-bag]';

function mockFetch(gapsResponse: () => Promise<Response>) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      return {
        ok: true,
        json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }),
      } as Response;
    }
    if (url.includes('/progression/gaps')) {
      return gapsResponse();
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  });
}

const emptyOk = async () => ({ ok: true, json: async () => ({ items: [] }) }) as Response;

describe('athlete progression empty state', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('the empty state is withheld while progression data is still loading', async () => {
    global.fetch = mockFetch(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    await screen.findByText(/Loading your progression data/);
    expect(screen.queryByText('No progression gaps assigned')).toBeNull();
  });

  test('the empty state appears once loading finishes with no gaps', async () => {
    global.fetch = mockFetch(emptyOk) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    await screen.findByText('No progression gaps assigned');
    await waitFor(() => expect(screen.queryByText(/Loading your progression data/)).toBeNull());
  });
});

// The floor room's photograph is brightest behind the heading (UI walk U-11), so
// the heading block sits on an opaque leather panel. jsdom paints nothing, so
// this pins the panel and what is inside it, not a measured ratio.
describe('athlete progression heading panel', () => {
  // The leather is the old look's; the new one's beam is progressionNewLook.test.tsx.
  beforeEach(wearTheOldLook);
  afterEach(() => {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  test('the back link and the intro line sit on a leather panel', async () => {
    global.fetch = mockFetch(emptyOk) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const panel = screen.getByTestId('progression-header-panel');
    expect(panel.classList.contains('mat-leather')).toBe(true);
    expect(panel.contains(screen.getByRole('link', { name: /^Back to/ }))).toBe(true);
    expect(panel.contains(screen.getByText(/What your coach wants you working on/))).toBe(true);
    await screen.findByText('No progression gaps assigned');
  });
});

// A gap card names two vocabulary terms -- its gap type and its severity -- and
// a lesson is stored against a term, never against the card. These pin that the
// card asks for both, that an athlete reads the gym's coaching as the gym's
// coaching, and that a term nobody has written about adds nothing to the page.
describe('rabbit holes on the athlete gap cards', () => {
  const GAP = {
    gap_id: 'gap-1',
    athlete_id: 'athlete-001',
    gap_type: 'technique',
    gap_description: 'Rear foot stays flat through the cross.',
    severity: 'high',
    status: 'identified',
    created_at: '2026-07-30T12:00:00.000Z',
    updated_at: '2026-07-30T12:00:00.000Z',
  };

  const LESSON: RabbitHoleLessonItem = {
    rabbit_hole_id: 'rh-1',
    title: 'Biomechanics of Kinetic Force Transfer',
    concept: 'Power does not generate in the shoulders.',
    homework: 'Thirty slow crosses, three seconds at full extension.',
    author_display_name: 'Coach Jason',
    citation: null,
  };

  let anchorsAsked: string[] = [];

  function mockWithLessons(byAnchor: Record<string, RabbitHoleLessonItem[]>) {
    anchorsAsked = [];
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      if (url.includes('/rabbit-holes/get')) {
        const body = JSON.parse(String(init?.body)) as { anchor_type: string; anchor_key: string };
        const anchor = `${body.anchor_type}:${body.anchor_key}`;
        anchorsAsked.push(anchor);
        return { ok: true, json: async () => ({ ok: true, rabbit_holes: byAnchor[anchor] ?? [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('the card asks for the gap type and the severity it names, not for the card', async () => {
    global.fetch = mockWithLessons({}) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    await waitFor(() => expect(anchorsAsked).toContain('gap_type:technique'));
    expect(anchorsAsked).toContain('severity:high');
  });

  test('an athlete reads the lesson as the gym coaching it is, with no evidence tier', async () => {
    global.fetch = mockWithLessons({ 'gap_type:technique': [LESSON] }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    const opener = await screen.findByRole('button', { name: /GO DEEPER \(1 LESSON\)/ });
    fireEvent.click(opener);

    expect(screen.getByText('Biomechanics of Kinetic Force Transfer')).toBeTruthy();
    expect(screen.getByText(/Power does not generate in the shoulders/)).toBeTruthy();
    expect(screen.getByText(/Thirty slow crosses/)).toBeTruthy();
    expect(screen.getByText(/Gym coaching/)).toBeTruthy();
    expect(screen.getByText(/Written by Coach Jason/)).toBeTruthy();

    // Hand-written teaching must never borrow SHADOW's evidence vocabulary.
    for (const tier of ['PROVEN', 'EMERGING', 'EXPERIMENTAL', 'RESEARCH_NEEDED']) {
      expect(screen.queryByText(tier)).toBeNull();
    }
  });

  test('F-118: the gap card dates the gap in words, in gym time, not 7/30/2026', async () => {
    global.fetch = mockWithLessons({}) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    expect(await screen.findByText('Identified Jul 30, 2026')).toBeTruthy();
    expect(screen.queryByText(/\d{1,2}\/\d{1,2}\/\d{4}/)).toBeNull();
  });

  test('a term nobody has written about leaves no expander behind', async () => {
    global.fetch = mockWithLessons({}) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    await waitFor(() => expect(anchorsAsked.length).toBeGreaterThan(0));
    expect(screen.queryByText(/GO DEEPER/)).toBeNull();
    // The gap itself still renders: a rabbit hole sits on top of the page's
    // real work and never replaces it.
    expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
  });

  test('a failed rabbit hole read leaves the gap card standing', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      if (url.includes('/rabbit-holes/get')) {
        throw new Error('rabbit holes offline');
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
    expect(screen.queryByText(/GO DEEPER/)).toBeNull();
  });
});

// A Coach Card is an assignment with NO gap behind it (gap_id null, per the
// coach-cards migration). The athlete's list renders it exactly like any
// other assignment -- name, description, the log-completion button -- and
// simply omits the "Assigned for" gap line instead of inventing a gap or
// crashing on the null.
describe('gap-free Coach Cards on the assignments list', () => {
  const COACH_CARD_ASSIGNMENT = {
    assignment_id: 'asg-card-1',
    gap_id: null,
    drill_name: 'Shadowbox',
    drill_description: 'Three rounds before Friday, southpaw looks.',
    drill_display_name: 'Shadowbox',
    drill_display_description: 'Three rounds before Friday, southpaw looks.',
    drill_difficulty: 'intermediate',
    frequency_per_week: 3,
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-08-20T10:00:00.000Z',
  };

  const GAP_DRIVEN_ASSIGNMENT = {
    assignment_id: 'asg-gap-1',
    gap_id: 'gap-1',
    drill_name: 'Pivot drill',
    drill_description: 'Rounds on the line.',
    drill_display_name: 'Pivot drill',
    drill_display_description: 'Rounds on the line.',
    drill_difficulty: 'intermediate',
    frequency_per_week: null,
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-08-20T11:00:00.000Z',
    // What the server sends a family reader (OD-2026-10-06-025 ruling 2): a
    // name, and no assigned_by_account_id.
    assigned_by_name: 'Coach J Rivera',
  };

  const GAP = {
    gap_id: 'gap-1',
    athlete_id: 'athlete-001',
    gap_type: 'technique',
    gap_description: 'Rear foot stays flat through the cross.',
    severity: 'high',
    status: 'assigned',
    created_at: '2026-07-30T12:00:00.000Z',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockWithAssignments() {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/gaps')) {
        return { ok: true, json: async () => ({ items: [GAP] }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return {
          ok: true,
          json: async () => ({ items: [COACH_CARD_ASSIGNMENT, GAP_DRIVEN_ASSIGNMENT] }),
        } as Response;
      }
      if (url.includes('/progression/completions')) {
        return { ok: true, json: async () => ({ items: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('a gap-free assignment renders unchanged next to a gap-driven one, minus the gap line', async () => {
    global.fetch = mockWithAssignments() as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    // The card renders as a full assignment.
    await screen.findByText('Shadowbox');
    expect(screen.getByText('Three rounds before Friday, southpaw looks.')).toBeTruthy();
    expect(screen.getByText('3x/week')).toBeTruthy();

    // The gap-driven neighbor keeps its "Assigned for" line; the card has
    // none -- exactly one such line on the page.
    expect(screen.getByText('Pivot drill')).toBeTruthy();
    expect(screen.getAllByText(/Assigned for:/)).toHaveLength(1);

    // The athlete can log against the card like any other assignment.
    const logButtons = screen.getAllByRole('button', { name: 'Log completion' });
    expect(logButtons).toHaveLength(2);
  });

  test('"Assigned by" names the coach when the server sends a name, and is absent when it does not', async () => {
    global.fetch = mockWithAssignments() as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    await screen.findByText('Pivot drill');
    // The server names every row for an athlete, Coach Cards included; the
    // Coach Card fixture here is left without a name to prove the optional
    // field renders nothing rather than a blank line. So exactly one card
    // says who assigned it, and it says the name.
    expect(screen.getAllByText(/Assigned by:/)).toHaveLength(1);
    expect(screen.getByText('Coach J Rivera')).toBeTruthy();
  });

  /* Lane AS-8, ATH-19: "Identified Gaps" is a heading over the gaps, so it is
     shown only when there is one, as the parent page does. An athlete whose
     only work is a Coach Card has no gap, and a heading over nothing reads as
     a list that failed to load. */
  test('"Identified Gaps" is shown over a gap, and not at all when the work has no gap', async () => {
    global.fetch = mockWithAssignments() as unknown as typeof fetch;
    const { unmount } = render(<AthleteProgressionIntelligencePage />);
    await screen.findByText('Pivot drill');
    expect(screen.getByRole('heading', { name: 'Identified Gaps' })).toBeTruthy();
    expect(screen.getByText('Rear foot stays flat through the cross.')).toBeTruthy();
    unmount();

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [COACH_CARD_ASSIGNMENT] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    render(<AthleteProgressionIntelligencePage />);
    await screen.findByText('Shadowbox');
    expect(screen.queryByRole('heading', { name: 'Identified Gaps' })).toBeNull();
    // The assignments keep their own heading and list; the page is not the empty state.
    expect(screen.getByRole('heading', { name: 'Drill Assignments' })).toBeTruthy();
    expect(screen.queryByText('No progression gaps assigned')).toBeNull();
  });
});

// An issued workout template keeps its shape on the athlete's screen (lane
// P7c, OD-2026-10-10-004 ruling 5): one workout, its steps in the coach's
// order, a block heading where the block changes, and beside each step what
// the template says. jsdom proves the order and the words; it cannot show how
// this reads on a gym tablet.
describe('an issued workout keeps its shape', () => {
  const assignment = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    assignment_id: id,
    gap_id: null,
    drill_id: `drill-${id}`,
    drill_name: name,
    drill_description: `${name} description.`,
    drill_display_name: name,
    drill_display_description: `${name} description.`,
    drill_difficulty: 'intermediate',
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-10-11T10:00:00.000Z',
    assigned_by_name: 'Coach J Rivera',
    ...extra,
  });

  // Sent in an order that is NOT the workout's, as the server's own sort (due
  // date, then newest) would: the screen takes the steps' order from the
  // workout, and the workout's PLACE from the first of its drills in this
  // list. One drill that is in no workout stands BETWEEN two of its steps, so
  // "the place of the first drill" and "the place of the last" differ.
  const ITEMS = [
    assignment('asg-loose', 'Shadowbox'),
    assignment('asg-3', 'Body Sparring'),
    assignment('asg-1', 'Skip Rope', { duration_minutes: 5 }),
    assignment('asg-late', 'Heavy Bag'),
    assignment('asg-4', 'Cooldown Walk', { status: 'cancelled' }),
    assignment('asg-2', 'Jab Ladder', { rep_count: 20 }),
  ];

  const WORKOUT = {
    issue_id: 'issue-1',
    athlete_id: 'athlete-001',
    template_name: 'Technical Tuesday',
    template_version: 2,
    issued_at: '2026-10-11T15:00:00.000Z',
    issued_by_name: 'Coach J Rivera',
    steps: [
      // Out of order on purpose too.
      { ordinal: 3, block: 'main_work', scale_level: 'C', contact_level: 'controlled_sparring', coach_note: 'Two rounds.\nCoach watching.', assignment_id: 'asg-3' },
      { ordinal: 1, block: 'warmup', scale_level: 'A', contact_level: 'none', coach_note: 'Easy pace.', assignment_id: 'asg-1' },
      { ordinal: 4, block: 'warmup', scale_level: null, contact_level: 'none', coach_note: '   ', assignment_id: 'asg-4' },
      { ordinal: 2, block: 'main_work', scale_level: null, contact_level: 'light_technical', coach_note: null, assignment_id: 'asg-2' },
    ],
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockAssigned(body: unknown) {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => body } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  async function renderAssigned(body: unknown) {
    const fetchMock = mockAssigned(body);
    global.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });
    return fetchMock;
  }

  /** The Drill Assignments section, located by its heading. */
  async function assignedSection(): Promise<HTMLElement> {
    const heading = await screen.findByRole('heading', { name: 'Drill Assignments' });
    return heading.closest('section') as HTMLElement;
  }

  /** Every heading in the section, in document order, as "level: text". */
  function headings(section: HTMLElement): string[] {
    return within(section)
      .getAllByRole('heading')
      .filter((heading) => heading.textContent !== 'Drill Assignments')
      .map((heading) => `${heading.tagName.toLowerCase()}: ${heading.textContent}`);
  }

  /** The card that holds one drill, found from its heading; it must hold that drill's own opener. */
  function cardOf(section: HTMLElement, drill: string): HTMLElement {
    const heading = within(section).getByRole('heading', { name: drill });
    const card = heading.closest(CARD) as HTMLElement;
    expect(within(card).getAllByRole('button', { name: /^Open drill:/ })).toHaveLength(1);
    expect(within(card).getByRole('button', { name: `Open drill: ${drill}` })).toBeTruthy();
    return card;
  }

  /** The whole text of the step lines on one card: nothing may be added to it unseen. */
  const stepLines = (card: HTMLElement) => within(card).getByTestId('step-notes').textContent;

  test('the workout is drawn once, whole, where the FIRST of its drills stands: steps in the order the coach wrote, a block heading wherever the block changes', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    expect(headings(section)).toEqual([
      // The server listed this drill first (dated work comes first); it stays first.
      'h3: Shadowbox',
      'h3: Technical Tuesday',
      'h4: warmup',
      'h5: Skip Rope',
      'h4: main work',
      'h5: Jab Ladder',
      'h5: Body Sparring',
      // The coach came back to the warm-up block at the end: it is shown
      // again, where the coach put it, not folded into the first one.
      'h4: warmup',
      'h5: Cooldown Walk',
      // The drill the server listed between two of the workout's drills is
      // not pulled into the workout: it follows it.
      'h3: Heavy Bag',
    ]);
    expect(section.textContent).not.toContain('Other drills');
    expect(within(section).getAllByTestId('issued-workout')).toHaveLength(1);
    // The heading says what it is, who it is from, when, and how many steps, and nothing else.
    expect(within(section).getByTestId('issued-workout').textContent).toMatch(
      /^WorkoutTechnical TuesdayFrom: Coach J Rivera · [^·]+ · 4 steps, in this order$/,
    );
  });

  test('each step says its number, then exactly: the scale level when the coach set one, the contact level as written, and the note', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    const skipRope = cardOf(section, 'Skip Rope');
    expect(within(skipRope).getByText('Step 1')).toBeTruthy();
    expect(stepLines(skipRope)).toBe('Scale: Easier (A)Contact: No contactNote: Easy pace.');

    const sparring = cardOf(section, 'Body Sparring');
    expect(within(sparring).getByText('Step 3')).toBeTruthy();
    expect(stepLines(sparring)).toBe('Scale: Harder (C)Contact: Controlled sparringNote: Two rounds.\nCoach watching.');
    // The note's own line break is drawn as one.
    expect(within(sparring).getByText(/Two rounds\./).className).toContain('whitespace-pre-line');
  });

  test('a scale level the coach left open is not shown and nothing is put in its place; a missing or blank note draws no note line', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    expect(stepLines(cardOf(section, 'Jab Ladder'))).toBe('Contact: Light technical contact');
    expect(stepLines(cardOf(section, 'Cooldown Walk'))).toBe('Contact: No contact');
  });

  test('the contact level is shown and nothing is said about it: a sparring step has no alert, no badge and no added line, and is logged like any other', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    const sparring = cardOf(section, 'Body Sparring');
    // Exactly the three lines the template has; a sentence added beside the
    // contact level would change this string.
    expect(stepLines(sparring)).toBe('Scale: Harder (C)Contact: Controlled sparringNote: Two rounds.\nCoach watching.');
    expect(within(section).queryByRole('alert')).toBeNull();
    expect(sparring.querySelector('.alert')).toBeNull();
    // It wears the same marks as a no-contact step with the same status, and
    // no others: the one badge both carry is the assignment's own status.
    const marks = (card: HTMLElement) => Array.from(card.querySelectorAll('.badge')).map((badge) => `${badge.className}|${badge.textContent}`);
    expect(marks(sparring)).toEqual(marks(cardOf(section, 'Skip Rope')));
    expect(marks(sparring)).toHaveLength(1);
    // Nothing is withheld from it either: the athlete logs it as any drill.
    expect(within(sparring).getByRole('button', { name: 'Log completion' })).toBeTruthy();
    expect(within(sparring).getByRole('button', { name: 'Open drill: Body Sparring' })).toBeTruthy();
  });

  test('a step is still the assignment it always was: its status, its reps and minutes, Open drill and Log completion', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    const skipRope = cardOf(section, 'Skip Rope');
    expect(within(skipRope).getByText('5 min')).toBeTruthy();
    expect(within(skipRope).getByRole('button', { name: 'Log completion' })).toBeTruthy();
    expect(within(cardOf(section, 'Jab Ladder')).getByText('20')).toBeTruthy();

    // A step the coach cancelled stays in its place, says so, and offers no log.
    const cooldown = cardOf(section, 'Cooldown Walk');
    expect(cooldown.textContent).toMatch(/cancelled/i);
    expect(within(cooldown).queryByRole('button', { name: 'Log completion' })).toBeNull();

    // Six assignments, six cards: none drawn twice, none dropped.
    expect(within(section).getAllByRole('button', { name: /^Open drill:/ })).toHaveLength(6);
  });

  test('assignments with no workout read as before: the server order, no workout or block heading, no step lines', async () => {
    await renderAssigned({ items: ITEMS, workouts: [] });
    const section = await assignedSection();

    expect(headings(section)).toEqual([
      'h3: Shadowbox',
      'h3: Body Sparring',
      'h3: Skip Rope',
      'h3: Heavy Bag',
      'h3: Cooldown Walk',
      'h3: Jab Ladder',
    ]);
    expect(within(section).queryByTestId('issued-workout')).toBeNull();
    expect(within(section).queryByTestId('step-notes')).toBeNull();
    expect(section.textContent).not.toMatch(/Step \d|Contact:|Note:|Scale:/);
  });

  test('an answer with no workouts key at all (an older server, an older issue) draws the flat list', async () => {
    await renderAssigned({ items: ITEMS });
    const section = await assignedSection();

    expect(headings(section)).toHaveLength(6);
    expect(within(section).queryByTestId('issued-workout')).toBeNull();
    expect(screen.queryByText('This screen did not load')).toBeNull();
  });

  test('a workout whose steps were not sent is not drawn, and a step that was not sent is left out of the count', async () => {
    const onlyThree = ITEMS.filter((item) => ['asg-1', 'asg-2', 'asg-loose'].includes(item.assignment_id));
    const elsewhere = { ...WORKOUT, issue_id: 'issue-2', template_name: 'Friday Pads', steps: [{ ...WORKOUT.steps[0], assignment_id: 'asg-not-sent' }] };
    await renderAssigned({ items: onlyThree, workouts: [WORKOUT, elsewhere] });
    const section = await assignedSection();

    expect(headings(section)).toEqual([
      'h3: Shadowbox',
      'h3: Technical Tuesday',
      'h4: warmup',
      'h5: Skip Rope',
      'h4: main work',
      'h5: Jab Ladder',
    ]);
    expect(within(section).getByTestId('issued-workout').textContent).toContain('2 steps, in this order');
    expect(section.textContent).not.toContain('Friday Pads');
  });

  test('each of two workouts is drawn where the first of its drills stands in the server order, with only its own steps', async () => {
    const second = {
      ...WORKOUT,
      issue_id: 'issue-2',
      template_name: 'Friday Pads',
      steps: [{ ordinal: 1, block: 'pads', scale_level: 'B', contact_level: 'none', coach_note: null, assignment_id: 'asg-loose' }],
    };
    // The workouts arrive in the other order; the place of each comes from
    // where its first drill stands among the assignments, not from that list.
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT, second] });
    const section = await assignedSection();

    expect(headings(section).filter((line) => line.startsWith('h3:'))).toEqual([
      'h3: Friday Pads',
      'h3: Technical Tuesday',
      'h3: Heavy Bag',
    ]);
    expect(headings(section).slice(0, 3)).toEqual(['h3: Friday Pads', 'h4: pads', 'h5: Shadowbox']);
  });

  test('an assignment two workouts both name is a step of the first only: it is drawn once, and the second workout does not count it', async () => {
    const claimsTheSame = {
      ...WORKOUT,
      issue_id: 'issue-2',
      template_name: 'Friday Pads',
      steps: [
        { ordinal: 1, block: 'pads', scale_level: 'B', contact_level: 'none', coach_note: null, assignment_id: 'asg-1' },
        { ordinal: 2, block: 'pads', scale_level: 'B', contact_level: 'none', coach_note: null, assignment_id: 'asg-late' },
      ],
    };
    // A step listed twice inside one workout is drawn once as well.
    const listedTwice = { ...WORKOUT, steps: [...WORKOUT.steps, { ...WORKOUT.steps[1] }] };
    await renderAssigned({ items: ITEMS, workouts: [listedTwice, claimsTheSame] });
    const section = await assignedSection();

    expect(within(section).getAllByRole('heading', { name: 'Skip Rope' })).toHaveLength(1);
    expect(within(section).getAllByRole('button', { name: /^Open drill:/ })).toHaveLength(6);
    const [first, second] = within(section).getAllByTestId('issued-workout');
    expect(first.textContent).toContain('Technical Tuesday');
    expect(first.textContent).toContain('4 steps, in this order');
    expect(second.textContent).toContain('Friday Pads');
    expect(second.textContent).toContain('1 step, in this order');
  });

  test('an issue id the answer repeats is one workout: the first entry is drawn, the repeat adds nothing and takes no drill', async () => {
    const repeat = {
      ...WORKOUT,
      template_name: 'A Repeat',
      steps: [{ ordinal: 1, block: 'pads', scale_level: 'B', contact_level: 'none', coach_note: null, assignment_id: 'asg-loose' }],
    };
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT, repeat] });
    const section = await assignedSection();

    expect(within(section).getAllByTestId('issued-workout')).toHaveLength(1);
    expect(section.textContent).not.toContain('A Repeat');
    // The drill the repeat named is still drawn, as the loose drill it is.
    expect(headings(section)[0]).toBe('h3: Shadowbox');
    expect(within(section).getAllByRole('button', { name: /^Open drill:/ })).toHaveLength(6);
  });

  test("opening a step's drill keeps that step's levels and note on screen, and no other step's", async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Open drill: Body Sparring' }));
    });

    const opened = (await screen.findByText('Your assignment')).closest('section') as HTMLElement;
    expect(within(opened).getByText('Body Sparring')).toBeTruthy();
    expect(within(opened).getByTestId('step-notes').textContent).toBe(
      'Scale: Harder (C)Contact: Controlled sparringNote: Two rounds.\nCoach watching.',
    );
    expect(within(opened).queryByRole('alert')).toBeNull();
  });

  test('opening a drill that is not a step of a workout shows no step lines', async () => {
    await renderAssigned({ items: ITEMS, workouts: [WORKOUT] });
    const section = await assignedSection();

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Open drill: Shadowbox' }));
    });

    const opened = (await screen.findByText('Your assignment')).closest('section') as HTMLElement;
    expect(within(opened).getByText('Shadowbox')).toBeTruthy();
    expect(within(opened).queryByTestId('step-notes')).toBeNull();
  });

  test('the workout says one step, not "1 steps", and names no coach when the server sent none', async () => {
    const single = { ...WORKOUT, issued_by_name: undefined, steps: [WORKOUT.steps[1]] };
    await renderAssigned({ items: ITEMS, workouts: [single] });
    const section = await assignedSection();

    const workout = within(section).getByTestId('issued-workout');
    expect(workout.textContent).toContain('1 step, in this order');
    expect(workout.textContent).not.toContain('From');
  });

  const step = WORKOUT.steps[0];
  const UNREADABLE: Array<[string, unknown]> = [
    ['not a list', { issue_id: 'issue-1' }],
    ['a workout that is null', [null]],
    ['a workout with no id', [{ ...WORKOUT, issue_id: 7 }]],
    ['a workout with no name', [{ ...WORKOUT, template_name: null }]],
    ['a workout with no date', [{ ...WORKOUT, issued_at: null }]],
    ['a workout whose date is not a date', [{ ...WORKOUT, issued_at: 'last Tuesday-ish' }]],
    // A number is not a date either, though Date.parse would read one out of it.
    ['a workout whose date is a number', [{ ...WORKOUT, issued_at: 5 }]],
    ['a coach name that is not text', [{ ...WORKOUT, issued_by_name: 42 }]],
    ['a workout with no steps list', [{ ...WORKOUT, steps: undefined }]],
    ['a step that is null', [{ ...WORKOUT, steps: [null] }]],
    ['a step with no assignment', [{ ...WORKOUT, steps: [{ ...step, assignment_id: undefined }] }]],
    ['a step with no block', [{ ...WORKOUT, steps: [{ ...step, block: undefined }] }]],
    ['a step whose scale level is not text', [{ ...WORKOUT, steps: [{ ...step, scale_level: 3 }] }]],
    ['a step whose contact level is missing', [{ ...WORKOUT, steps: [{ ...step, contact_level: null }] }]],
    ['a step whose note is not text', [{ ...WORKOUT, steps: [{ ...step, coach_note: 5 }] }]],
    ['a step whose order is not a number', [{ ...WORKOUT, steps: [{ ...step, ordinal: 'first' }] }]],
  ];

  test.each(UNREADABLE)('workouts the screen cannot read (%s) are a failed load, never a flat list passed off as the whole workout', async (_label, workouts) => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    await renderAssigned({ items: ITEMS, workouts });

    await screen.findByText('This screen did not load');
    expect(screen.getByText(/Your drills did not load\. Nothing is lost/)).toBeTruthy();
    // Nothing of the list is drawn, in any order, and neither empty state
    // (this fixture has no gaps, so the outer one is the one that could show).
    expect(screen.queryByText('Skip Rope')).toBeNull();
    expect(screen.queryByText('No progression gaps assigned')).toBeNull();
    expect(screen.queryByText('No drills assigned yet')).toBeNull();
    expect(consoleError).toHaveBeenCalled();
  });

  test('every one of those answers is readable once its one fault is put right, so each refusal is that fault', async () => {
    await renderAssigned({ items: ITEMS, workouts: [{ ...WORKOUT, extra_key_the_screen_ignores: true }] });
    const section = await assignedSection();

    expect(within(section).getAllByTestId('issued-workout')).toHaveLength(1);
    expect(screen.queryByText('This screen did not load')).toBeNull();
  });
});

// The one thing an athlete must never be handed on their own screen: the
// developer's half of the conversation. This page used to render
// `Failed to fetch gaps: ${res.status}` and `Log failed (${res.status})`
// straight into the alert -- a stored HTTP status, read off a gym tablet by a
// kid. These pin the copy a failure produces, in both directions: no status
// code and no fetch jargon on screen, and the status still on the console for
// whoever has to debug it.
describe('a failure speaks to the athlete, not to the developer', () => {
  const DEVELOPER_TEXT = /\b[45]\d\d\b|Failed to fetch|Log failed/i;

  const ASSIGNMENT = {
    assignment_id: 'asg-1',
    gap_id: null,
    drill_name: 'Return-to-guard shadow rounds',
    drill_description: 'Three rounds, hands back to the chin.',
    drill_difficulty: 'foundational',
    rep_count: 30,
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-08-20T10:00:00.000Z',
  };

  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function loggedCause(event: string): Record<string, unknown> | undefined {
    const call = consoleError.mock.calls.find(
      ([arg]) => (arg as { event?: string } | undefined)?.event === event,
    );
    const error = (call?.[0] as { error?: unknown } | undefined)?.error;
    return error instanceof Error ? (error.cause as Record<string, unknown> | undefined) : undefined;
  }

  test('a 500 on the gaps read renders no status code and no fetch jargon', async () => {
    global.fetch = mockFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(DEVELOPER_TEXT);
    expect(document.body.textContent).not.toMatch(DEVELOPER_TEXT);

    // What it says instead: what did not happen, what is still true, what to do.
    expect(alert.textContent).toContain('The gaps your coach wrote down did not load');
    expect(alert.textContent).toContain('Nothing is lost');
    expect(alert.textContent).toContain('they are still there');
  });

  test('the status stays on the console for whoever is debugging the tablet', async () => {
    global.fetch = mockFetch(async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);
    await screen.findByRole('alert');

    expect(loggedCause('athlete-progression-load-failed')).toEqual({ status: 503 });
  });

  test("a dead network does not get to write the athlete's copy itself", async () => {
    // The browser's own message for a rejected fetch is the literal string
    // "Failed to fetch", so rendering err.message would have leaked developer
    // text on the one failure nobody in this repo authored.
    global.fetch = mockFetch(() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(DEVELOPER_TEXT);
    expect(alert.textContent).toContain('This screen did not load');
  });

  test('a failed read never claims the coach assigned nothing', async () => {
    global.fetch = mockFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);
    await screen.findByRole('alert');

    // Both empty-record claims are about the athlete's COACH. A read that
    // failed gives the page no standing to make either one.
    expect(screen.queryByText('No progression gaps assigned')).toBeNull();
    expect(screen.queryByText('No drills assigned yet')).toBeNull();
    expect(screen.queryByText(/Your coaches will identify gaps/)).toBeNull();
  });

  test('a refused log says so in words, and what the athlete typed is still in the box', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [ASSIGNMENT] }) } as Response;
      }
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        // Exactly what this endpoint answers a bad log with -- a sentence
        // written for a developer, and a status.
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'Assignment does not belong to the specified athlete' }),
        } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Log completion' }));
    fireEvent.change(screen.getByLabelText('Reps completed (optional)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Notes (optional)'), { target: { value: 'Hands came back every round.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save log' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(DEVELOPER_TEXT);
    expect(alert.textContent).not.toContain('Assignment does not belong');
    expect(alert.textContent).toContain('That log did not save');

    // "What you typed is still in the box" has to be true when the page says it.
    expect((screen.getByLabelText('Reps completed (optional)') as HTMLInputElement).value).toBe('30');
    expect((screen.getByLabelText('Notes (optional)') as HTMLTextAreaElement).value).toBe('Hands came back every round.');

    // A failed WRITE is not a failed read: the drill that was read fine is
    // still on screen, and no empty-record claim is made.
    expect(screen.getByText(ASSIGNMENT.drill_description)).toBeTruthy();
    expect(screen.queryByText('No drills assigned yet')).toBeNull();

    // The developer's half of it is on the console, not on the tablet.
    expect(loggedCause('athlete-progression-log-failed')).toEqual({
      status: 400,
      detail: { error: 'Assignment does not belong to the specified athlete' },
    });
  });

  test('a save repeated after a failed one carries the same completion_key; a changed entry gets a new one (22C-F11)', async () => {
    let post = 0;
    const keys: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [ASSIGNMENT] }) } as Response;
      }
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        post += 1;
        keys.push(JSON.parse(String(init.body)).completion_key);
        // The first two sends never get a reply; the third lands.
        return post < 3
          ? ({ ok: false, status: 502, json: async () => ({}) } as unknown as Response)
          : ({ ok: true, status: 201, json: async () => ({}) } as Response);
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Log completion' }));
    fireEvent.change(screen.getByLabelText('Reps completed (optional)'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save log' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Save log' }));
    await waitFor(() => expect(post).toBe(2));
    await screen.findByRole('alert');
    fireEvent.change(screen.getByLabelText('Reps completed (optional)'), { target: { value: '31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save log' }));
    await waitFor(() => expect(post).toBe(3));

    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  test('a gateway that answers with no JSON at all still gets a sentence, not a number', async () => {
    // The old fallback here was `Log failed (${res.status})` -- reached
    // exactly when the body has no `error` to borrow, which is when a proxy
    // or a gateway answers instead of the app.
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [ASSIGNMENT] }) } as Response;
      }
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } } as unknown as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Log completion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save log' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(DEVELOPER_TEXT);
    expect(alert.textContent).toContain('That log did not save');
    expect(loggedCause('athlete-progression-log-failed')).toEqual({ status: 502, detail: {} });
  });

  test('two presses of Save log in the same tick send one log (#1529)', async () => {
    let finish: ((value: Response) => void) | null = null;
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [ASSIGNMENT] }) } as Response;
      }
      if (url.includes('/progression/completions') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { finish = resolve; });
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Log completion' }));
    const save = screen.getByRole('button', { name: 'Save log' });

    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    await act(async () => {
      finish?.({ ok: true, json: async () => ({ ok: true }) } as Response);
    });

    const posts = fetchMock.mock.calls.filter(([url, init]) =>
      String(url).includes('/progression/completions') && (init as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(1);
  });
});

// W-D4B (OD-2026-09-19-001): the drill a piece of assigned work was issued
// against, opened from that work. Opening is READING -- one GET, keyed by the
// assignment, and nothing written. The assignment stays on screen above the
// drill so the athlete reads it as THIS work, and the drill offers no way to
// log: logging stays on the assignment, one Back away. The list the drill was
// opened from is hidden, not unmounted, and jsdom loads no CSS -- so its
// buttons are still in the tree, and every query below is scoped with within().
describe('W-D4B: opening the drill an assignment was issued against', () => {
  // An id with characters a query string must escape, so an encoded read can
  // be told apart from one that pasted the id in raw.
  const ASSIGNMENT_ID = 'asg:7/jab';
  const ASSIGNMENT_NAME = 'Jab return shadow rounds';
  const DRILL_NAME = 'Jab return to guard';
  const INSTRUCTION_PATH = '/api/pilot/progression/drill-instruction';

  // The page's own copy, pinned here word for word.
  const LEARNING_IS_NOT_LOGGING =
    'Reading the drill does not log your work. When you have done it, go back to your assigned work and use Log completion.';
  const ALREADY_LOGGED = 'This work is already logged as complete. Reading the drill does not change it.';
  const DRILL_DID_NOT_LOAD = 'The drill did not load. Nothing about your assignment changed — try again in a minute.';
  // ONE line for every state that has nothing to open. Whether the gym wrote
  // the drill itself, took it from the reference library, or has since retired
  // it is how the library is assembled and governed -- provenance an athlete's
  // screen does not carry (OD-2026-09-19-001 role projection).
  // Word for word, and with no "right now": the line states what is so, and
  // makes no suggestion about when that might change.
  const DRILL_NOTHING_TO_OPEN =
    'There are no library instructions to open for this drill. What your coach wrote for this work is above — ask your coach how to run it.';
  const LOADING_THE_DRILL = 'Loading the drill…';
  const DRILL_IS_BELOW = `${DRILL_NAME}: the drill is below.`;

  // The words the per-state lines this page used to show were built from --
  // who wrote the drill, whether it is linked, whether it is in the library,
  // whether it was retired or changed. None of them may reach an athlete, in
  // any state. The neutral line above matches none of these.
  const PROVENANCE =
    /gym wrote|wrote this drill itself|library instructions for it|not linked|gym's library|retired|changed this drill|reference|version|operational|promot/i;

  // The assignment's own wording, and the drill's snapshot beside it.
  const ASSIGNMENT_DESCRIPTION = 'Three rounds, the hand comes home after every jab.';
  const SNAPSHOT_DESCRIPTION = 'Hands home after every jab.';

  const GAP = {
    gap_id: 'gap-1',
    athlete_id: 'athlete-001',
    gap_type: 'technique',
    gap_description: 'Lead hand drifts low after the jab.',
    severity: 'high',
    status: 'assigned',
    created_at: '2026-09-10T12:00:00.000Z',
  };

  // drill_id is the OPERATIONAL version the work was issued against. The
  // display name is the assignment's own snapshot wording, deliberately not
  // the library drill's name, so the two can be told apart on screen.
  const DRILL_ASSIGNMENT = {
    assignment_id: ASSIGNMENT_ID,
    drill_id: 'op-drill-v1',
    gap_id: 'gap-1',
    drill_name: 'Jab return',
    drill_description: SNAPSHOT_DESCRIPTION,
    drill_display_name: ASSIGNMENT_NAME,
    drill_display_description: ASSIGNMENT_DESCRIPTION,
    drill_difficulty: 'foundational',
    rep_count: 40,
    duration_minutes: 15,
    frequency_per_week: 3,
    due_date: '2026-09-30',
    completion_percentage: 25,
    status: 'in_progress',
    created_at: '2026-09-18T10:00:00.000Z',
  };

  // Written before drills had identity: no drill to open, so no opener.
  const LEGACY_ASSIGNMENT = {
    assignment_id: 'asg-legacy-1',
    drill_id: null,
    gap_id: null,
    drill_name: 'Skipping rope',
    drill_description: 'Ten minutes, steady rhythm.',
    drill_difficulty: 'foundational',
    duration_minutes: 10,
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-08-01T10:00:00.000Z',
  };

  // What the route answers an athlete: the athlete-safe projection with NO
  // drill_id key. On that projection drill_id is the reference pointer, and it
  // never leaves the server.
  const ATHLETE_INSTRUCTION = {
    assignment_id: ASSIGNMENT_ID,
    assigned_by: 'Coach Jason',
    state: 'available',
    audience: 'athlete',
    drill: {
      name: DRILL_NAME,
      purpose: 'Bring the lead hand home before the next beat.',
      setup: 'Partner holds one mitt at technical distance.',
      execution:
        'Step in behind the jab and touch the mitt.\n\nBring the hand straight back to the chin before the mitt moves.',
      contact_level: 'light_technical',
      requires_coach_authorization: true,
      cues: ['Hand home first', 'Chin down'],
      what_good_looks_like: 'Hand is back at the chin before the next beat',
      what_bad_looks_like: 'Hand drops on the way back',
      common_errors: 'Pawing the jab',
      corrections: 'Slow the tempo until the hand comes home every time',
      equipment_needed: 'focus mitt',
      scale_levels: [
        { scale_level: 'A', is_starting_point: false, demand_description: 'Half pace, no partner.', constraint_applied: '', contact_level: 'none', coach_watch_point: 'Is the athlete repeating it unprompted?' },
        { scale_level: 'B', is_starting_point: true, demand_description: 'The drill as designed.', constraint_applied: 'One jab at a time.', contact_level: 'light_technical', coach_watch_point: 'Can the athlete respond to one cue?' },
        { scale_level: 'C', is_starting_point: false, demand_description: 'Partner counters with a slow hook.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Does the return survive a counter?' },
      ],
      stop_rules: [
        { ordinal: 1, condition_text: 'Stop when the hand stops coming home.', scope: 'drill_specific', rule_kind: 'technique_degradation', origin: 'drill' },
        { ordinal: 2, condition_text: 'Stop when fatigue breaks decision quality.', scope: 'universal', rule_kind: 'fatigue', origin: 'drill' },
        { ordinal: 3, condition_text: 'Re-warm before contact after about twenty minutes idle.', scope: 'universal', rule_kind: 'warmup_decay', origin: 'drill' },
      ],
      // The gym's stored-once rules (pilot.universal_stop_rules) that apply to
      // this drill, carried on assigned work as on Learn.
      universal_stop_rules: [
        { ordinal: 1, condition_text: 'Stop on any sign of injury.', rule_kind: 'safety', origin: 'universal' },
      ],
    },
  };

  const json = (body: unknown, status = 200) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  // Which branch of the fake each request reached, in order. The list read
  // matches on '/progression/assignments'; the instruction read's query string
  // is '?assignment_id=', which does NOT contain that substring -- this log is
  // what shows the two were routed apart rather than one answering for both.
  let routed: string[] = [];

  function mockAssignedWork(options: {
    assignments?: unknown[];
    instruction?: () => Promise<Response>;
  } = {}) {
    routed = [];
    const assignments = options.assignments ?? [DRILL_ASSIGNMENT, LEGACY_ASSIGNMENT];
    const instruction = options.instruction ?? (async () => json(ATHLETE_INSTRUCTION));
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        routed.push('session');
        return json({ authenticated: true, athlete_id: 'athlete-001' });
      }
      if (url.includes('/progression/gaps')) {
        routed.push('gaps');
        return json({ items: [GAP] });
      }
      if (url.includes('/progression/assignments')) {
        routed.push('assignments');
        return json({ items: assignments });
      }
      if (url.includes('/progression/completions')) {
        if (init?.method === 'POST') {
          routed.push('completion-write');
          return json({ ok: true }, 201);
        }
        routed.push('completions');
        return json({ items: [] });
      }
      if (url.includes(`${INSTRUCTION_PATH}?assignment_id=`)) {
        routed.push('instruction');
        return instruction();
      }
      if (url.includes('/progression/gap-justification')) {
        routed.push('gap-justification');
        return json({ items: [] });
      }
      if (url.includes('/rabbit-holes/get')) {
        routed.push('rabbit-hole');
        return json({ ok: true, rabbit_holes: [] });
      }
      // The skill path (map item 16) reads on every load; a GET, routed so
      // the assertions below still see every other call.
      if (url.includes('/athlete/skill-progression') && (init?.method ?? 'GET') === 'GET') {
        routed.push('skill-path');
        return json({ steps: [], acrossAll: [], records: {}, unlinked: 0 });
      }
      routed.push(`unrouted ${url}`);
      return json({ items: [] });
    });
  }

  function method(init: unknown): string {
    return ((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase();
  }

  /** Renders the page and waits until everything it reads on mount has landed. */
  async function renderAssignedWork(fetchMock: jest.Mock) {
    global.fetch = fetchMock as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    const opener = await screen.findByRole('button', { name: `Open drill: ${ASSIGNMENT_NAME}` });
    // The gap card's two rabbit holes read (by POST) on mount. Let them land
    // first, so a snapshot taken after this counts only what opening does.
    await waitFor(() => expect(routed.filter((r) => r === 'rabbit-hole')).toHaveLength(2));
    return opener;
  }

  /** The container the list sits in -- the element the page hides. */
  function assignedWorkList(): HTMLElement {
    const section = screen.getByRole('heading', { name: 'Drill Assignments' }).closest('section');
    return section?.parentElement as HTMLElement;
  }

  /** Clicks the opener and returns the opened view: Back, the assignment context, and the drill. */
  function openDrill(opener: HTMLElement): HTMLElement {
    fireEvent.click(opener);
    return screen.getByRole('button', { name: 'Back to your assigned work' }).parentElement as HTMLElement;
  }

  /** The value a <dt> labels inside the assignment context. */
  function contextValue(context: HTMLElement, label: string): string | null | undefined {
    return within(context).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;
  }

  /**
   * The opened view's one live region. Every outcome line -- loading, did not
   * load, nothing to open, the drill is below -- is announced from inside it,
   * and nothing else in the opened view claims a live role.
   */
  function outcomeRegion(openedView: HTMLElement): HTMLElement {
    const regions = within(openedView).getAllByRole('status');
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute('aria-live')).toBe('polite');
    expect(within(openedView).queryAllByRole('alert')).toEqual([]);
    return regions[0];
  }

  /** An instruction read that answers only when the test says so. */
  function heldInstruction() {
    let answer: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    return { read: () => pending, answer: (response: Response) => answer(response) };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('only work linked to a drill offers to open it', async () => {
    await renderAssignedWork(mockAssignedWork());

    // Exactly one opener on the page, and it is the linked assignment's.
    const openers = screen.getAllByRole('button', { name: /^Open drill/ });
    expect(openers).toHaveLength(1);
    expect(openers[0].getAttribute('aria-label')).toBe(`Open drill: ${ASSIGNMENT_NAME}`);
    expect(openers[0].id).toBe(`assignment-open-${ASSIGNMENT_ID}`);

    // The legacy row renders as it always did -- log control and all -- with
    // no opener to a drill that is not there.
    const legacyCard = screen.getByText('Skipping rope').closest(CARD) as HTMLElement;
    expect(within(legacyCard).queryByRole('button', { name: /Open drill/ })).toBeNull();
    expect(within(legacyCard).getByRole('button', { name: 'Log completion' })).toBeTruthy();
  });

  test('opening reads the one instruction by assignment id, and writes nothing', async () => {
    const fetchMock = mockAssignedWork();
    const opener = await renderAssignedWork(fetchMock);
    const callsBefore = fetchMock.mock.calls.length;
    const routedBefore = routed.length;

    openDrill(opener);
    await screen.findByRole('article', { name: DRILL_NAME });

    // Exactly one request, and it is a GET.
    const opened = fetchMock.mock.calls.slice(callsBefore);
    expect(opened).toHaveLength(1);
    const [url, init] = opened[0];
    expect(method(init)).toBe('GET');

    // Keyed by the assignment and nothing else: no drill id, no reference id,
    // nothing the client could use to pick a version. The id is encoded.
    const read = new URL(String(url), 'http://localhost');
    expect(read.pathname).toBe(INSTRUCTION_PATH);
    expect([...read.searchParams.keys()]).toEqual(['assignment_id']);
    expect(read.searchParams.get('assignment_id')).toBe(ASSIGNMENT_ID);
    expect(String(url)).toContain(`assignment_id=${encodeURIComponent(ASSIGNMENT_ID)}`);

    // Routed apart from the list read, which ran once on mount and not again.
    expect(String(url)).not.toContain('/progression/assignments');
    expect(routed.slice(routedBefore)).toEqual(['instruction']);
    expect(routed.filter((r) => r === 'assignments')).toHaveLength(1);

    // Nothing written because of opening -- and nothing written at all. The
    // only non-GETs this page has sent are the session check and the gap
    // card's two rabbit-hole reads, all on mount, before the drill was opened.
    const allCalls = fetchMock.mock.calls.map(([u, i]) => ({ url: String(u), method: method(i) }));
    const nonGets = allCalls
      .map((call, index) => ({ ...call, index }))
      .filter((call) => call.method !== 'GET');
    expect(nonGets.map((call) => (call.url.endsWith(SESSION_PATH) ? 'session' : call.url.includes('/rabbit-holes/get') ? 'rabbit-hole' : call.url)))
      .toEqual(['session', 'rabbit-hole', 'rabbit-hole']);
    expect(nonGets.every((call) => call.index < callsBefore)).toBe(true);
    expect(allCalls.some((call) => call.url.includes('/progression/completions') && call.method !== 'GET')).toBe(false);

    // The reference pointer is never asked for: no library read, no drills read.
    expect(allCalls.some((call) => call.url.includes('/api/pilot/drill-library'))).toBe(false);
    expect(allCalls.some((call) => call.url.includes('/api/pilot/drills'))).toBe(false);
    expect(routed.filter((r) => r.startsWith('unrouted'))).toEqual([]);
  });

  // ALGO-IMPROVE slice 14a (#3005, 8299302130, point 4).
  test('a drill issued at a level says the level on its card, and opens that level with its own contact', async () => {
    const drill = {
      ...ATHLETE_INSTRUCTION.drill, contact_level: 'none',
      scale_levels: [
        { scale_level: 'B', is_starting_point: true, demand_description: 'As designed.', constraint_applied: '', contact_level: 'none', coach_watch_point: '' },
        { scale_level: 'C', is_starting_point: false, demand_description: 'Live.', constraint_applied: '', contact_level: 'controlled_sparring', coach_watch_point: '' },
      ],
    };
    const opener = await renderAssignedWork(mockAssignedWork({
      assignments: [{ ...DRILL_ASSIGNMENT, demand_level: 'C' }], instruction: async () => json({ ...ATHLETE_INSTRUCTION, drill }),
    }));
    expect(within(opener.closest(CARD) as HTMLElement).getByText('Scale: Harder (C)')).toBeTruthy();

    const openedView = openDrill(opener);
    const article = await within(openedView).findByRole('article', { name: DRILL_NAME });
    const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
    expect(within(context).getByText('Scale: Harder (C)')).toBeTruthy();
    expect(within(context).getByText('Contact: Controlled sparring')).toBeTruthy();
    // The drill's own contact is lower, and is never said without being named as the drill's.
    expect(within(article).getByText("Drill's contact level: No contact")).toBeTruthy();
    expect(within(openedView).queryByText(/^(Contact: )?No contact$/)).toBeNull();
    const level = (name: string) => within(article).getByText(name, { selector: 'summary' }).closest('details') as HTMLDetailsElement;
    expect([level('Harder (C) · set for this drill · Controlled sparring').open, level('Standard (B) · where to start').open]).toEqual([true, false]);
  });

  test('a level the drill has no row for: its contact is not said, and the drill\'s own is named as the drill\'s', async () => {
    const openedView = openDrill(await renderAssignedWork(mockAssignedWork({
      assignments: [{ ...DRILL_ASSIGNMENT, demand_level: 'C' }], instruction: async () => json({ ...ATHLETE_INSTRUCTION, drill: { ...ATHLETE_INSTRUCTION.drill, contact_level: 'none', scale_levels: [] } }),
    })));
    await within(openedView).findByText("Drill's contact level: No contact");
    expect(within(openedView).getByRole('region', { name: ASSIGNMENT_NAME }).textContent).not.toContain('Contact:');
    expect(within(openedView).queryByText('No contact')).toBeNull();
  });

  test('a drill issued at no level says none, on its card and opened', async () => {
    const opener = await renderAssignedWork(mockAssignedWork());
    expect(document.body.textContent).not.toContain('Scale:');
    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });
    expect(within(openedView).getByRole('region', { name: ASSIGNMENT_NAME }).textContent).not.toMatch(/Scale:|Contact:/);
  });

  test('the opened drill sits under the assignment it was opened from', async () => {
    const opener = await renderAssignedWork(mockAssignedWork());
    const list = assignedWorkList();
    expect(list.classList.contains('hidden')).toBe(false);

    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });

    // The list is hidden -- not gone -- and Back is offered.
    expect(list.classList.contains('hidden')).toBe(true);
    expect(list.isConnected).toBe(true);
    expect(within(openedView).getByRole('button', { name: 'Back to your assigned work' })).toBeTruthy();

    // The assignment comes first, in its own words: the snapshot name, not the
    // library drill's, with who set it and every figure the card carried.
    const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
    expect(within(context).getByText('Your assignment')).toBeTruthy();
    expect(within(context).getByText(ASSIGNMENT_NAME)).toBeTruthy();
    // The coach's own words for this work, under its name -- the opened view
    // is never emptier than the card it came from. The assignment's wording
    // wins over the drill's snapshot, exactly as on the card.
    expect(within(context).getByText(ASSIGNMENT_DESCRIPTION)).toBeTruthy();
    expect(within(context).queryByText(SNAPSHOT_DESCRIPTION)).toBeNull();
    expect(contextValue(context, 'From')).toBe('Coach Jason');
    expect(contextValue(context, 'Due')).toBe('Sep 30, 2026');
    expect(contextValue(context, 'Reps')).toBe('40');
    expect(contextValue(context, 'Duration')).toBe('15 min');
    expect(contextValue(context, 'Frequency')).toBe('3x/week');
    expect(contextValue(context, 'Progress')).toBe('25% · in progress');

    // Learning is not logging, said in words.
    expect(within(context).getByText(LEARNING_IS_NOT_LOGGING)).toBeTruthy();

    // Focus lands on the assignment, not on <body> under a hidden button.
    await waitFor(() => expect(document.activeElement).toBe(context));
  });

  test('the opened drill is the athlete instruction: safety first, steps in order, nothing to log', async () => {
    const opener = await renderAssignedWork(mockAssignedWork());
    const openedView = openDrill(opener);
    const article = await within(openedView).findByRole('article', { name: DRILL_NAME });

    // Keyed by the assignment: the client never had a drill id to key it by.
    expect(article.getAttribute('aria-labelledby')).toBe(`drill-detail-assignment-${ASSIGNMENT_ID}`);

    // Safety, always open: the gym's rules once above the card, the drill's own on it.
    const safety = article.parentElement as HTMLElement;
    const gymSafety = within(openedView).getAllByRole('region', { name: 'Gym safety' });
    expect(gymSafety).toHaveLength(1);
    expect(gymSafety[0].closest('details')).toBeNull();
    expect(article.contains(gymSafety[0])).toBe(false);
    expect(within(safety).getByText(/Light technical contact/)).toBeTruthy();
    expect(within(safety).getByText(/Only run this drill with a coach who has approved it/)).toBeTruthy();
    const stopGroup = (heading: string) =>
      [...(within(safety).getByText(heading).nextElementSibling?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
    // Owner ruling R3: the drill's own rules -- the row labelled
    // scope='universal' included -- under one heading, and only the gym's
    // stored-once rule under "for every drill".
    expect(stopGroup('Stop rules')).toEqual([
      'Stop when the hand stops coming home.',
      'Stop when fatigue breaks decision quality.',
    ]);
    expect(stopGroup('Stop rules for every drill')).toEqual(['Stop on any sign of injury.']);
    expect(stopGroup('Before contact or maximal effort')).toEqual(['Re-warm before contact after about twenty minutes idle.']);

    // The two paragraphs the author wrote come back as two ordered steps.
    const howItRuns = within(article).getByRole('heading', { name: 'How it runs' }).parentElement as HTMLElement;
    const steps = within(howItRuns).getByRole('list');
    expect(steps.tagName).toBe('OL');
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Step in behind the jab and touch the mitt.',
      'Bring the hand straight back to the chin before the mitt moves.',
    ]);

    expect(within(article).getByText('Bring the lead hand home before the next beat.')).toBeTruthy();
    expect(within(article).getByText('Partner holds one mitt at technical distance.')).toBeTruthy();
    expect(within(article).getByText('focus mitt')).toBeTruthy();
    expect(within(article).getByText('Hand home first')).toBeTruthy();
    expect(within(article).getByText('Pawing the jab')).toBeTruthy();
    expect(within(article).getByText(/Standard \(B\) · where to start/)).toBeTruthy();

    // Rendered for an athlete: no coach watch points, no source or version.
    expect(within(article).queryByText(/Can the athlete respond to one cue/)).toBeNull();
    expect(within(article).queryByText(/Watch for:/)).toBeNull();
    expect(within(article).queryByText('Source and version')).toBeNull();
    expect(within(article).queryByText(/^Content:/)).toBeNull();

    // Learning, kept apart from doing: Back is the only control in the opened
    // view, and there is nowhere to type a log.
    expect(within(openedView).queryAllByRole('button', { name: /log|complete|save/i })).toEqual([]);
    expect(within(openedView).getAllByRole('button').map((b) => b.textContent)).toEqual(['Back to your assigned work']);
    expect(within(openedView).queryAllByRole('spinbutton')).toEqual([]);
    expect(within(openedView).queryAllByRole('textbox')).toEqual([]);
  });

  test('Back returns to the list as it was, focus on the opener, with nothing reloaded', async () => {
    const fetchMock = mockAssignedWork();
    const opener = await renderAssignedWork(fetchMock);
    const list = assignedWorkList();
    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });
    const callsOpen = fetchMock.mock.calls.length;

    fireEvent.click(within(openedView).getByRole('button', { name: 'Back to your assigned work' }));

    expect(list.classList.contains('hidden')).toBe(false);
    expect(screen.queryByRole('article', { name: DRILL_NAME })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to your assigned work' })).toBeNull();
    // Same node as before: the list was hidden, never torn down.
    expect(document.getElementById(`assignment-open-${ASSIGNMENT_ID}`)).toBe(opener);

    // Focus returns to the control that opened the drill, one frame later.
    await waitFor(() => expect(document.activeElement).toBe(opener));

    // Nothing on the list reloaded -- no re-read, and no rabbit hole asked twice.
    expect(fetchMock.mock.calls.length).toBe(callsOpen);
  });

  test('after Back, Log completion records exactly what it always has', async () => {
    const fetchMock = mockAssignedWork();
    const opener = await renderAssignedWork(fetchMock);
    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });
    fireEvent.click(within(openedView).getByRole('button', { name: 'Back to your assigned work' }));

    const card = opener.closest(CARD) as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Log completion' }));
    fireEvent.change(within(card).getByLabelText('Reps completed (optional)'), { target: { value: '12' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Save log' }));

    await waitFor(() => expect(routed).toContain('completion-write'));
    const posts = fetchMock.mock.calls.filter(([u, i]) => String(u).includes('/progression/completions') && method(i) === 'POST');
    expect(posts).toHaveLength(1);
    const [url, init] = posts[0];
    expect(String(url).endsWith('/api/pilot/progression/completions')).toBe(true);
    // The body the log has always sent -- nothing about the drill that was
    // read, and no marker that it was.
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      assignment_id: ASSIGNMENT_ID,
      athlete_id: 'athlete-001',
      completion_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      reps_completed: 12,
    });

    // The page re-reads after a saved log; let that land before the test ends.
    await waitFor(() => expect(routed.filter((r) => r === 'assignments')).toHaveLength(2));
    await screen.findByRole('button', { name: `Open drill: ${ASSIGNMENT_NAME}` });
  });

  test.each([404, 500])(
    'a %i from the instruction read says the drill did not load -- as status, never as an alert',
    async (status) => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const opener = await renderAssignedWork(
        mockAssignedWork({ instruction: async () => json({ error: 'Not found' }, status) }),
      );
      expect(screen.queryByRole('alert')).toBeNull();

      const openedView = openDrill(opener);
      const failure = await within(openedView).findByText(DRILL_DID_NOT_LOAD);

      // Announced from the one live region, and alone in it. The line has no
      // role of its own -- a second status, or an alert, would be a second
      // announcement competing with the first.
      const notice = outcomeRegion(openedView);
      expect(notice.contains(failure)).toBe(true);
      expect(failure.hasAttribute('role')).toBe(false);
      expect(notice.textContent).toBe(DRILL_DID_NOT_LOAD);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(within(openedView).queryByRole('article')).toBeNull();
      expect(within(openedView).queryByText(/Loading the drill/)).toBeNull();
      // A network failure is not a fact about the drill.
      expect(within(openedView).queryByText(DRILL_NOTHING_TO_OPEN)).toBeNull();
      // No status code on the tablet; it stays on the console.
      expect(openedView.textContent).not.toMatch(/\b[45]\d\d\b|drill-instruction read answered/);
      expect(
        consoleError.mock.calls.some(([arg]) => (arg as { event?: string } | undefined)?.event === 'drill-instruction-load-failed'),
      ).toBe(true);

      // The assignment is still there, unchanged, with its learning-vs-logging line.
      const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
      expect(contextValue(context, 'Progress')).toBe('25% · in progress');
      expect(within(context).getByText(LEARNING_IS_NOT_LOGGING)).toBeTruthy();
      expect(within(context).getByText(ASSIGNMENT_DESCRIPTION)).toBeTruthy();
      // The read that would have named the coach never answered, and the row
      // is still drawn -- in the words every athlete surface falls back to.
      expect(contextValue(context, 'From')).toBe('Your coach');
    },
  );

  // The route sends an athlete ONE non-available state ('unavailable') for all
  // of these. The page is pinned against the other two anyway: were the server
  // ever to let a staff state through, the athlete would still read the one
  // neutral line, never which kind of "nothing" it was.
  test.each(['unavailable', 'gym_written', 'no_drill'])(
    'state %s reads as the one neutral line, carries no provenance, and opens no drill',
    async (state) => {
      const opener = await renderAssignedWork(
        mockAssignedWork({
          instruction: async () => json({ assignment_id: ASSIGNMENT_ID, assigned_by: 'Coach Jason', state }),
        }),
      );

      const openedView = openDrill(opener);
      const line = await within(openedView).findByText(DRILL_NOTHING_TO_OPEN);

      // The exact sentence, alone in the live region: not a failure, not a
      // loading line, and no drill announced below.
      const notice = outcomeRegion(openedView);
      expect(notice.contains(line)).toBe(true);
      expect(notice.textContent).toBe(DRILL_NOTHING_TO_OPEN);
      expect(line.textContent).not.toContain('right now');
      expect(within(openedView).queryByText(DRILL_DID_NOT_LOAD)).toBeNull();
      expect(within(openedView).queryByRole('article')).toBeNull();

      // Nothing on the opened view says who wrote the drill, whether it is
      // linked or in the library, or what became of it.
      expect(openedView.textContent).not.toMatch(PROVENANCE);

      // "What your coach wrote for this work is above" has to be true when the
      // page says it: the assignment's own description, above the line.
      const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
      expect(within(context).getByText(ASSIGNMENT_DESCRIPTION)).toBeTruthy();
      expect(context.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // The assignment context stands, including who set the work.
      expect(contextValue(context, 'From')).toBe('Coach Jason');
      expect(within(context).getByText(LEARNING_IS_NOT_LOGGING)).toBeTruthy();
    },
  );

  test('while the drill is loading, the assignment already says who set it', async () => {
    const held = heldInstruction();
    const opener = await renderAssignedWork(mockAssignedWork({ instruction: held.read }));

    const openedView = openDrill(opener);
    const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });

    // The read is out and has not answered. The From row is drawn all the
    // same, and the loading line is announced from the one live region.
    await waitFor(() => expect(routed).toContain('instruction'));
    expect(contextValue(context, 'From')).toBe('Your coach');
    expect(within(context).getByText(ASSIGNMENT_DESCRIPTION)).toBeTruthy();
    expect(outcomeRegion(openedView).textContent).toBe(LOADING_THE_DRILL);
    expect(within(openedView).queryByRole('article')).toBeNull();

    // Once it answers, the row names the coach the read derived.
    await act(async () => {
      held.answer(json(ATHLETE_INSTRUCTION));
    });
    await within(openedView).findByRole('article', { name: DRILL_NAME });
    expect(contextValue(context, 'From')).toBe('Coach Jason');
    expect(outcomeRegion(openedView).textContent).toBe(DRILL_IS_BELOW);
  });

  test('an opened drill is announced by name from the live region, to a screen reader only', async () => {
    const opener = await renderAssignedWork(mockAssignedWork());
    const openedView = openDrill(opener);
    const article = await within(openedView).findByRole('article', { name: DRILL_NAME });

    // Focus stays on the assignment, so the live region is what tells a
    // screen-reader user the drill arrived -- and where.
    const notice = outcomeRegion(openedView);
    expect(notice.textContent).toBe(DRILL_IS_BELOW);
    expect(within(notice).getByText(DRILL_IS_BELOW).classList.contains('sr-only')).toBe(true);
    // "Below" is true: the drill follows the region, outside it, so its whole
    // body is not read out as one announcement.
    expect(notice.contains(article)).toBe(false);
    expect(notice.compareDocumentPosition(article) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(openedView).queryByText(DRILL_NOTHING_TO_OPEN)).toBeNull();
    expect(within(openedView).queryByText(DRILL_DID_NOT_LOAD)).toBeNull();
  });

  test("an assignment with no description of its own shows the drill's snapshot wording", async () => {
    const plain = { ...DRILL_ASSIGNMENT, drill_display_description: undefined };
    const opener = await renderAssignedWork(mockAssignedWork({ assignments: [plain, LEGACY_ASSIGNMENT] }));

    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });

    const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
    expect(within(context).getByText(SNAPSHOT_DESCRIPTION)).toBeTruthy();
  });

  test('completed work says it is already logged, and that reading does not change it', async () => {
    const completed = { ...DRILL_ASSIGNMENT, status: 'completed', completion_percentage: 100 };
    const opener = await renderAssignedWork(mockAssignedWork({ assignments: [completed, LEGACY_ASSIGNMENT] }));

    const openedView = openDrill(opener);
    await within(openedView).findByRole('article', { name: DRILL_NAME });

    const context = within(openedView).getByRole('region', { name: ASSIGNMENT_NAME });
    expect(within(context).getByText(ALREADY_LOGGED)).toBeTruthy();
    expect(within(context).queryByText(LEARNING_IS_NOT_LOGGING)).toBeNull();
    expect(contextValue(context, 'Progress')).toBe('100% · completed');
    expect(within(openedView).queryAllByRole('button', { name: /log|complete|save/i })).toEqual([]);
  });

  // A-FIN-04. The athlete's Floor lists their open coach work and links HERE
  // for the two things it does not do itself -- read the drill, log the work --
  // so there is one opener and one log form. These pin that a link lands on
  // this page's own controls, only for work in the list the server returned
  // for this athlete, and that following one writes nothing.
  describe("A-FIN-04: a link from the Floor lands on this page's own controls", () => {
    function arriveFromFloor(query: Record<string, string>) {
      window.history.replaceState(null, '', `/athlete/progression-intelligence?${new URLSearchParams(query).toString()}`);
    }

    /** Lets every effect the landing could trigger run, so "nothing happened" is a real observation. */
    async function settle() {
      await act(async () => {
        await Promise.resolve();
      });
    }

    function completionWrites(fetchMock: jest.Mock) {
      return fetchMock.mock.calls.filter(([u, i]) => String(u).includes('/progression/completions') && method(i) !== 'GET');
    }

    afterEach(() => {
      window.history.replaceState(null, '', '/');
    });

    test("intent=instruction opens that assignment's drill, reads the one instruction, and writes nothing", async () => {
      arriveFromFloor({ assignment: ASSIGNMENT_ID, intent: 'instruction' });
      const fetchMock = mockAssignedWork();
      await renderAssignedWork(fetchMock);

      expect(await screen.findByRole('article', { name: DRILL_NAME })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Back to your assigned work' })).toBeTruthy();
      expect(routed.filter((r) => r === 'instruction')).toHaveLength(1);
      expect(completionWrites(fetchMock)).toEqual([]);
      // Reading is not logging: no form was opened on the way.
      expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
    });

    test("intent=log opens that assignment's own Log completion form, focused, and only Save writes", async () => {
      arriveFromFloor({ assignment: ASSIGNMENT_ID, intent: 'log' });
      // The re-read after a save is held for one timer tick, the way a real
      // network holds it. Answered instantly, the reload's loading -> loaded
      // flip lands in one render and nothing downstream ever sees it -- which
      // would let a link that is NOT spent after one use pass this test.
      const answer = mockAssignedWork();
      let gapReads = 0;
      const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/progression/gaps') && ++gapReads > 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return answer(input, init);
      });
      const opener = await renderAssignedWork(fetchMock);

      const card = opener.closest(CARD) as HTMLElement;
      const reps = await within(card).findByLabelText('Reps completed (optional)');
      await waitFor(() => expect(document.activeElement).toBe(reps));
      // Only the named assignment's form -- the legacy row's stays closed.
      const legacyCard = screen.getByText('Skipping rope').closest(CARD) as HTMLElement;
      expect(within(legacyCard).queryByLabelText('Reps completed (optional)')).toBeNull();
      // Landing wrote nothing and read no drill.
      expect(completionWrites(fetchMock)).toEqual([]);
      expect(routed).not.toContain('instruction');

      // It is the page's one log form, so it records exactly what it always has.
      fireEvent.change(reps, { target: { value: '12' } });
      fireEvent.click(within(card).getByRole('button', { name: 'Save log' }));
      await waitFor(() => expect(completionWrites(fetchMock)).toHaveLength(1));
      expect(JSON.parse(String((completionWrites(fetchMock)[0][1] as RequestInit).body))).toEqual({
        assignment_id: ASSIGNMENT_ID,
        athlete_id: 'athlete-001',
        completion_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
        reps_completed: 12,
      });

      // The saved log re-reads the list; the link is spent, so the form does not
      // reopen. The re-read is only over once each assignment's completions have
      // been read again (two assignments, twice), so wait for that before
      // claiming the form stayed shut.
      await waitFor(() => expect(routed.filter((r) => r === 'assignments')).toHaveLength(2));
      await waitFor(() => expect(routed.filter((r) => r === 'completions')).toHaveLength(4));
      await screen.findByRole('button', { name: `Open drill: ${ASSIGNMENT_NAME}` });
      await settle();
      await settle();
      expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
    });

    test.each(['instruction', 'log'])(
      "an id that is not in this athlete's own list opens nothing and asks the server for nothing more (intent=%s)",
      async (intent) => {
        arriveFromFloor({ assignment: 'someone-elses-assignment', intent });
        const fetchMock = mockAssignedWork();
        await renderAssignedWork(fetchMock);
        await settle();

        expect(screen.queryByRole('button', { name: 'Back to your assigned work' })).toBeNull();
        expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
        expect(routed).not.toContain('instruction');
        expect(completionWrites(fetchMock)).toEqual([]);
        // The id went nowhere: it was only ever looked up in the list already returned.
        expect(fetchMock.mock.calls.some(([u]) => String(u).includes('someone-elses'))).toBe(false);
        expect(routed.filter((r) => r === 'assignments')).toHaveLength(1);
      },
    );

    test('a link cannot open what the card itself would not offer', async () => {
      // Completed work offers no log form; work with no drill offers no opener.
      const completed = { ...DRILL_ASSIGNMENT, status: 'completed', completion_percentage: 100 };

      arriveFromFloor({ assignment: ASSIGNMENT_ID, intent: 'log' });
      const first = mockAssignedWork({ assignments: [completed, LEGACY_ASSIGNMENT] });
      await renderAssignedWork(first);
      await settle();
      expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
      expect(completionWrites(first)).toEqual([]);
    });

    test('a link to work with no drill behind it reads no instruction', async () => {
      arriveFromFloor({ assignment: 'asg-legacy-1', intent: 'instruction' });
      const fetchMock = mockAssignedWork();
      await renderAssignedWork(fetchMock);
      await settle();

      expect(routed).not.toContain('instruction');
      expect(screen.queryByRole('button', { name: 'Back to your assigned work' })).toBeNull();
    });

    test('an intent the page does not know does nothing', async () => {
      arriveFromFloor({ assignment: ASSIGNMENT_ID, intent: 'delete' });
      const fetchMock = mockAssignedWork();
      await renderAssignedWork(fetchMock);
      await settle();

      expect(routed).not.toContain('instruction');
      expect(screen.queryByLabelText('Reps completed (optional)')).toBeNull();
      expect(completionWrites(fetchMock)).toEqual([]);
    });
  });
});

// The skill path (map item 16). Its order comes from the server; these pin what
// the page does with it: steps in order, "not mapped yet" instead of an empty
// list, the athlete's own SKILL-01 drills, and a failed read that says so
// without blanking the rest of the page.
describe('your skill path', () => {
  const PATH = {
    steps: [
      {
        step: 1,
        families: [{ familyId: 'SKILL-01', name: 'Stance / Guard / Reset', prerequisites: [] }],
      },
      {
        step: 2,
        families: [
          {
            familyId: 'SKILL-02',
            name: 'Jab System',
            prerequisites: [{ familyId: 'SKILL-01', name: 'Stance / Guard / Reset' }],
          },
        ],
      },
    ],
    acrossAll: [{ familyId: 'SKILL-11', name: 'Skill Under Fatigue', registryText: 'core skills seeded' }],
    records: {
      'SKILL-01': {
        state: 'mapped',
        items: [{ assignment_id: 'asg-9', drill_display_name: 'Guard reset off the jab', status: 'in_progress' }],
      },
      'SKILL-02': { state: 'not_mapped' },
      'SKILL-11': { state: 'not_mapped' },
    },
    unlinked: 1,
  };

  function mockPath(pathResponse: () => Promise<Response>) {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/athlete/skill-progression')) return pathResponse();
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('steps render in the order the server sends, each with what it needs', async () => {
    global.fetch = mockPath(async () => ({ ok: true, json: async () => PATH }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const section = await screen.findByRole('region', { name: 'Your Skill Path' });
    await within(section).findByText('Stance / Guard / Reset');
    const steps = within(section).getAllByText(/^Step \d$/).map((n) => n.textContent);
    expect(steps).toEqual(['Step 1', 'Step 2']);
    expect(within(section).getByText('Starts here')).toBeTruthy();
    expect(within(section).getByText('Needs: Stance / Guard / Reset')).toBeTruthy();
    expect(within(section).getByText('Alongside every step')).toBeTruthy();
  });

  test("the athlete's own SKILL-01 drill is listed; unmapped families say so instead of looking empty", async () => {
    global.fetch = mockPath(async () => ({ ok: true, json: async () => PATH }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const section = await screen.findByRole('region', { name: 'Your Skill Path' });
    expect(await within(section).findByText('Guard reset off the jab')).toBeTruthy();
    expect(within(section).getAllByText(/^Not mapped yet/)).toHaveLength(2);
    expect(within(section).getByText(/1 of your drills is not linked to a skill family yet/)).toBeTruthy();
  });

  test('a mapped family with no drills says none are assigned, not "not mapped"', async () => {
    const empty = { ...PATH, records: { ...PATH.records, 'SKILL-01': { state: 'mapped', items: [] } }, unlinked: 0 };
    global.fetch = mockPath(async () => ({ ok: true, json: async () => empty }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    const section = await screen.findByRole('region', { name: 'Your Skill Path' });
    expect(await within(section).findByText('None of your assigned drills are in this family yet.')).toBeTruthy();
    expect(within(section).queryByText(/not linked to a skill family/)).toBeNull();
  });

  test('a failed path read says so and leaves the rest of the page standing', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = mockPath(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    expect(await screen.findByText(/Your skill path did not load/)).toBeTruthy();
    expect(await screen.findByText('No progression gaps assigned')).toBeTruthy();
    expect(screen.queryByText(/500/)).toBeNull();
  });

  test('a body without the path shape is treated as a failed read, not an empty path', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = mockPath(async () => ({ ok: true, json: async () => ({ items: [] }) }) as Response) as unknown as typeof fetch;

    render(<AthleteProgressionIntelligencePage />);

    expect(await screen.findByText(/Your skill path did not load/)).toBeTruthy();
  });
});

// 16C-F1: verifyCompletion stamps verified_at for a dispute too. The athlete must
// read a dispute as a dispute, never "Verified on <date>" under a Disputed badge.
describe('a disputed completion is shown as disputed', () => {
  const ASSIGNMENT = {
    assignment_id: 'asg-d-1',
    gap_id: null,
    drill_name: 'Shadowbox',
    drill_description: 'Rounds.',
    drill_display_name: 'Shadowbox',
    drill_display_description: 'Rounds.',
    drill_difficulty: 'intermediate',
    frequency_per_week: null,
    completion_percentage: 0,
    status: 'in_progress',
    created_at: '2026-08-20T10:00:00.000Z',
  };
  const completion = (id: string, verification_status: string) => ({
    completion_id: id,
    assignment_id: 'asg-d-1',
    completed_at: '2026-08-21T15:00:00.000Z',
    verification_status,
    verified_at: '2026-08-22T15:00:00.000Z',
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockWith(items: unknown[]) {
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/assignments')) {
        return { ok: true, json: async () => ({ items: [ASSIGNMENT] }) } as Response;
      }
      if (url.includes('/progression/completions')) {
        return { ok: true, json: async () => ({ items }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
  }

  test('a disputed log says Disputed on the date and never Verified on', async () => {
    global.fetch = mockWith([completion('c1', 'disputed')]) as unknown as typeof fetch;
    render(<AthleteProgressionIntelligencePage />);
    expect(await screen.findByText(/Disputed on/)).toBeTruthy();
    expect(screen.queryByText(/Verified on/)).toBeNull();
  });

  test('a verified log still says Verified on and not Disputed on', async () => {
    global.fetch = mockWith([completion('c2', 'verified')]) as unknown as typeof fetch;
    render(<AthleteProgressionIntelligencePage />);
    expect(await screen.findByText(/Verified on/)).toBeTruthy();
    expect(screen.queryByText(/Disputed on/)).toBeNull();
  });
});

// TRAIN-1 (16C-F4): the athlete reads their own gap justification through the route as it is.
describe('"Why this gap" on the athlete\'s own gap cards', () => {
  const GAP_RULE = { gap_id: 'gap-rule', athlete_id: 'athlete-001', gap_type: 'recovery', gap_description: 'Sleep has been short.', severity: 'medium', status: 'identified', created_at: '2026-07-30T12:00:00.000Z' };
  const GAP_MANUAL = { gap_id: 'gap-manual', athlete_id: 'athlete-001', gap_type: 'technique', gap_description: 'Rear foot stays flat.', severity: 'high', status: 'identified', created_at: '2026-07-30T12:00:00.000Z' };
  let reads: string[] = [];

  function world(justification: () => Response | Promise<Response>) {
    reads = [];
    return jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body }) as Response;
      if (url.endsWith(SESSION_PATH)) return json({ authenticated: true, athlete_id: 'athlete-001' });
      if (url.includes('/progression/gaps')) return json({ items: [GAP_RULE, GAP_MANUAL] });
      if (url.includes('/progression/gap-justification')) {
        reads.push(url);
        return justification();
      }
      return json({ items: [] });
    });
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('a gap a rule found has a Why control that opens its one plain sentence; a gap with no sentence has none', async () => {
    global.fetch = world(() => ({
      ok: true, status: 200,
      json: async () => ({ items: [{ gap_id: 'gap-rule', explanation: 'Your check-ins show less sleep than usual lately.' }] }),
    }) as Response) as unknown as typeof fetch;
    render(<AthleteProgressionIntelligencePage />);
    await screen.findByText('Sleep has been short.');

    const why = await screen.findByRole('button', { name: 'Why this gap' });
    expect(screen.getAllByRole('button', { name: 'Why this gap' })).toHaveLength(1);
    expect(screen.queryByText('Your check-ins show less sleep than usual lately.')).toBeNull();
    fireEvent.click(why);
    expect(screen.getByText('Your check-ins show less sleep than usual lately.')).toBeTruthy();
    expect(why.getAttribute('aria-expanded')).toBe('true');

    // Read once, for the signed-in athlete's own id, through the existing route.
    expect(reads).toHaveLength(1);
    expect(new URL(reads[0], 'http://localhost').searchParams.get('athlete_id')).toBe('athlete-001');
  });

  test('a failed read says the reasons could not be read, and invents no sentence or control', async () => {
    global.fetch = world(() => ({ ok: false, status: 500, json: async () => ({ error: 'no' }) }) as Response) as unknown as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<AthleteProgressionIntelligencePage />);
    expect(await screen.findByTestId('gap-why-unreadable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Why this gap' })).toBeNull();
    expect(screen.getByText('Sleep has been short.')).toBeTruthy();
  });

  test('an empty answer leaves the cards as they were: no control and no unreadable line', async () => {
    global.fetch = world(() => ({ ok: true, status: 200, json: async () => ({ items: [] }) }) as Response) as unknown as typeof fetch;
    render(<AthleteProgressionIntelligencePage />);
    await screen.findByText('Sleep has been short.');
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Why this gap' })).toBeNull();
    expect(screen.queryByTestId('gap-why-unreadable')).toBeNull();
  });
});

// TRAIN-2 PR a (20C-F9, 20C-F6): a failed history read says so and is never drawn as no history;
// reps read as logged, a 0 included, and a blank reads "not given".
describe('TRAIN-2: the athlete\'s completion history', () => {
  const step = (id: string, name: string) => ({
    assignment_id: id, gap_id: null, drill_name: name, drill_description: 'Three rounds.',
    drill_difficulty: 'foundational', rep_count: 30, completion_percentage: 0, status: 'in_progress',
    created_at: '2026-08-20T10:00:00.000Z',
  });
  const done = (assignmentId: string, reps: number | null) => ({
    completion_id: `c-${assignmentId}-${reps}`, assignment_id: assignmentId, notes: '',
    verification_status: 'pending', completed_at: '2026-09-20T12:00:00.000Z', reps_completed: reps ?? undefined,
  });

  function start(completionFor: (assignmentId: string) => Response) {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.endsWith(SESSION_PATH)) return ok({ authenticated: true, athlete_id: 'athlete-001' });
      if (url.includes('/progression/gaps')) return ok({ items: [] });
      if (url.includes('/progression/assignments')) return ok({ items: [step('asg-a', 'Jab rounds'), step('asg-b', 'Slip rounds')], workouts: [] });
      if (url.includes('/progression/completions')) return completionFor(new URL(url, 'http://x').searchParams.get('assignment_id') ?? '');
      return ok({ items: [] });
    }) as unknown as typeof fetch;
  }
  const answer = (items: unknown[]) => ({ ok: true, status: 200, json: async () => ({ items }) }) as Response;

  afterEach(() => jest.restoreAllMocks());

  test('a failed history read for one drill says it did not load; it is not an empty list, and the other drill still shows its history', async () => {
    start((id) => (id === 'asg-a'
      ? ({ ok: false, status: 500, json: async () => ({}) } as Response)
      : answer([done('asg-b', 8)])));
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Jab rounds');
    const failedCard = screen.getByText('Jab rounds').closest(CARD) as HTMLElement;
    const okCard = screen.getByText('Slip rounds').closest(CARD) as HTMLElement;
    expect(within(failedCard).getByTestId('history-unreadable').textContent).toContain('did not load');
    expect(within(failedCard).queryByText('Completion History')).toBeNull();
    expect(within(okCard).queryByTestId('history-unreadable')).toBeNull();
    expect(within(okCard).getByText('Completed 8 reps')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\b500\b/);
  });

  test('a history that answered says nothing about not loading', async () => {
    start(() => answer([]));
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Jab rounds');
    expect(screen.queryByTestId('history-unreadable')).toBeNull();
  });

  test('reps read as logged: 0 is 0, blank is not given', async () => {
    start((id) => answer(id === 'asg-a' ? [done('asg-a', 0)] : [done('asg-b', null)]));
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Jab rounds');
    expect(screen.getByText('Completed 0 reps')).toBeTruthy();
    expect(screen.getByText('Reps not given')).toBeTruthy();
  });

  test('a typed 0 is sent as 0, and an empty box sends no reps', async () => {
    start(() => answer([]));
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Jab rounds');
    const sent = async (value: string) => {
      // The saved log re-reads the list, so the card is looked up afresh each time.
      const card = (await screen.findByText('Jab rounds')).closest(CARD) as HTMLElement;
      fireEvent.click(within(card).getAllByRole('button', { name: 'Log completion' })[0]);
      fireEvent.change(await within(card).findByLabelText('Reps completed (optional)'), { target: { value } });
      (global.fetch as jest.Mock).mockClear();
      await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Save log' })); });
      const post = (global.fetch as jest.Mock).mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === 'POST');
      return JSON.parse(String((post![1] as RequestInit).body));
    };
    expect(await sent('0')).toMatchObject({ reps_completed: 0 });
    expect(await sent('')).not.toHaveProperty('reps_completed');
  });
});

// TRAIN-2 PR b (20C-F4, 21C-F5): after the athlete's own log, and on return, the Skill Path and
// the reasons for the gaps are read again; the cards stay on screen while they are.
describe('TRAIN-2: the page reads again after a log and on return', () => {
  const asg = {
    assignment_id: 'asg-a', gap_id: null, drill_name: 'Jab rounds', drill_description: 'Three rounds.',
    drill_difficulty: 'foundational', rep_count: 30, completion_percentage: 0, status: 'assigned',
    created_at: '2026-08-20T10:00:00.000Z',
  };
  const gap = (id: string) => ({
    gap_id: id, athlete_id: 'athlete-001', gap_type: 'technique', gap_description: `Gap ${id}`,
    severity: 'high', status: 'identified', created_at: '2026-07-30T12:00:00.000Z',
  });
  const path = (family: string) => ({
    steps: [{ step: 1, families: [{ familyId: 'SKILL-01', name: family, prerequisites: [] }] }],
    acrossAll: [], records: { 'SKILL-01': { state: 'not_mapped' } }, unlinked: 0,
  });

  interface World {
    gaps: unknown[];
    why: Array<{ gap_id: string; explanation: string }>;
    whyOk: boolean;
    path: unknown;
    pathOk: boolean;
    pathReads: number;
    whyReads: number;
    gapReads: number;
  }
  function start(world: World) {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      const bad = () => ({ ok: false, status: 500, json: async () => ({}) }) as Response;
      if (url.endsWith(SESSION_PATH)) return ok({ authenticated: true, athlete_id: 'athlete-001' });
      if (url.includes('/progression/completions') && init?.method === 'POST') return ok({ ok: true });
      if (url.includes('/progression/gap-justification')) { world.whyReads += 1; return world.whyOk ? ok({ items: world.why }) : bad(); }
      if (url.includes('/progression/gaps')) { world.gapReads += 1; return ok({ items: world.gaps }); }
      if (url.includes('/progression/assignments')) return ok({ items: [asg], workouts: [] });
      if (url.includes('/progression/completions')) return ok({ items: [] });
      if (url.includes('/athlete/skill-progression')) { world.pathReads += 1; return world.pathOk ? ok(world.path) : bad(); }
      return ok({ items: [] });
    }) as unknown as typeof fetch;
  }
  const world = (): World => ({ gaps: [gap('g1')], why: [{ gap_id: 'g1', explanation: 'Reason one.' }], whyOk: true, path: path('Stance'), pathOk: true, pathReads: 0, whyReads: 0, gapReads: 0 });

  async function saveLog() {
    const card = (await screen.findByText('Jab rounds')).closest(CARD) as HTMLElement;
    fireEvent.click(within(card).getAllByRole('button', { name: 'Log completion' })[0]);
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Save log' })); });
  }
  const comeBack = async () => {
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      await new Promise((r) => setTimeout(r, 1100));
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };

  afterEach(() => jest.restoreAllMocks());

  test('after a log the Skill Path is read again and the new answer is drawn; a failed re-read keeps the good one (20C-F4)', async () => {
    const w = world();
    start(w);
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Stance');
    expect(w.pathReads).toBe(1);
    w.path = path('Stance and guard');
    await saveLog();
    await screen.findByText('Stance and guard');
    expect(w.pathReads).toBe(2);
    w.pathOk = false;
    await saveLog();
    await waitFor(() => expect(w.pathReads).toBe(3));
    expect(screen.getByText('Stance and guard')).toBeTruthy();
    expect(screen.queryByText(/skill path did not load/i)).toBeNull();
  });

  test('a gap that arrives with the reload gets its reason, and a failed first read of the reasons is retried (21C-F5)', async () => {
    const w = world();
    w.whyOk = false;
    start(w);
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('The reasons for these gaps could not be read.');
    w.whyOk = true;
    w.gaps = [gap('g1'), gap('g2')];
    w.why = [{ gap_id: 'g1', explanation: 'Reason one.' }, { gap_id: 'g2', explanation: 'Reason two.' }];
    await saveLog();
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Why this gap/ })).toHaveLength(2));
    expect(screen.queryByText('The reasons for these gaps could not be read.')).toBeNull();
  });

  test('a failed re-read after a good load keeps the screen as it was, with no "did not load" alert (20C-F4)', async () => {
    const w = world();
    start(w);
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Jab rounds');
    const real = global.fetch as jest.Mock;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/progression/gaps')
        ? ({ ok: false, status: 500, json: async () => ({}) } as Response)
        : real(input, init)) as unknown as typeof fetch;
    await saveLog();
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(screen.getByText('Jab rounds')).toBeTruthy();
    expect(screen.queryByText('This screen did not load')).toBeNull();
  });

  test('a return to the screen reads again, and the cards stay put instead of the loading state (20C-F4)', async () => {
    const w = world();
    start(w);
    await act(async () => { render(<AthleteProgressionIntelligencePage />); });
    await screen.findByText('Stance');
    const gapsBefore = w.gapReads;
    w.path = path('Stance, new');
    await comeBack();
    await screen.findByText('Stance, new');
    expect(w.gapReads).toBeGreaterThan(gapsBefore);
    expect(screen.queryByText(/Loading your progression data/)).toBeNull();
    expect(screen.getByText('Jab rounds')).toBeTruthy();
  });
});

describe('TRAIN-3 PR c: a deferred gap reads as the plain words (30C-F3)', () => {
  test('the athlete sees "Put off for now", not the raw status word', async () => {
    const DEFERRED = {
      gap_id: 'gap-d', athlete_id: 'athlete-001', gap_type: 'technique', gap_description: 'Rear foot stays flat.',
      severity: 'high', status: 'deferred', created_at: '2026-07-30T12:00:00.000Z',
    };
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, athlete_id: 'athlete-001' }) } as Response;
      }
      if (url.includes('/progression/gaps')) return { ok: true, json: async () => ({ items: [DEFERRED] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<AthleteProgressionIntelligencePage />);
    });

    expect(await screen.findByText('Put off for now')).toBeTruthy();
    expect(screen.queryByText('deferred')).toBeNull();
  });
});

// DRILLOPEN-1: the drill opens at the level the coach picked for the step (26B-F4, 26E-F7), and a
// failed re-read after a saved log says so (24E-F6).
describe('DRILLOPEN-1: the opened drill and the log read back', () => {
  const asg = (id: string, name: string) => ({
    assignment_id: id,
    gap_id: null,
    drill_id: `drill-${id}`,
    drill_name: name,
    drill_description: `${name} description.`,
    drill_display_name: name,
    drill_display_description: `${name} description.`,
    drill_difficulty: 'intermediate',
    completion_percentage: 0,
    status: 'assigned',
    created_at: '2026-10-11T10:00:00.000Z',
  });
  const ITEMS = [asg('a1', 'Jab Ladder'), asg('a2', 'Body Sparring'), asg('a3', 'Skip Rope'), asg('a4', 'Heavy Bag')];
  const step = (ordinal: number, id: string, scale: string | null) => ({
    ordinal,
    block: 'main_work',
    scale_level: scale,
    contact_level: 'none',
    coach_note: null,
    assignment_id: id,
  });
  // a1 -> level A, a2 -> level C, a3 -> no level; a4 is in no workout.
  const WORKOUT = {
    issue_id: 'issue-1',
    athlete_id: 'athlete-001',
    template_name: 'Technical Tuesday',
    template_version: 1,
    issued_at: '2026-10-11T15:00:00.000Z',
    issued_by_name: 'Coach J Rivera',
    steps: [step(1, 'a1', 'A'), step(2, 'a2', 'C'), step(3, 'a3', null)],
  };
  const level = (scale: string, start: boolean) => ({
    scale_level: scale,
    is_starting_point: start,
    demand_description: `Demand ${scale}.`,
    constraint_applied: '',
    contact_level: 'none',
    coach_watch_point: '',
  });
  const INSTRUCTION = {
    state: 'available',
    audience: 'athlete',
    drill: {
      name: 'Opened drill',
      purpose: 'Purpose.',
      setup: 'Setup.',
      execution: 'Do it.',
      contact_level: 'none',
      requires_coach_authorization: false,
      cues: [],
      scale_levels: [level('A', false), level('B', true), level('C', false)],
      stop_rules: [],
      universal_stop_rules: [],
    },
  };

  const json = (body: unknown, status = 200) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  interface World {
    gaps: () => Promise<Response>;
    /** Assignment ids whose completions read fails. */
    historyFails: Set<string>;
    workouts: unknown[];
    gapReads: number;
    items?: unknown[];
  }
  const newWorld = (): World => ({ gaps: async () => json({ items: [] }), historyFails: new Set(), workouts: [WORKOUT], gapReads: 0 });

  function start(w: World) {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) return json({ authenticated: true, athlete_id: 'athlete-001' });
      if (url.includes('/progression/completions') && init?.method === 'POST') return json({ ok: true }, 201);
      if (url.includes('/progression/completions')) {
        const id = new URL(url, 'http://x').searchParams.get('assignment_id') ?? '';
        return w.historyFails.has(id) ? json({}, 500) : json({ items: [] });
      }
      if (url.includes('/progression/drill-instruction')) return json({ assignment_id: 'x', ...INSTRUCTION });
      if (url.includes('/progression/gaps')) {
        w.gapReads += 1;
        return w.gaps();
      }
      if (url.includes('/progression/assignments')) return json({ items: w.items ?? ITEMS, workouts: w.workouts });
      return json({ items: [] });
    }) as unknown as typeof fetch;
  }

  const cardOfDrill = async (name: string) =>
    (await screen.findByRole('heading', { name })).closest(CARD) as HTMLElement;

  async function openDrillOf(name: string) {
    const card = await cardOfDrill(name);
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: `Open drill: ${name}` }));
    });
    await screen.findByText('Your assignment');
    await screen.findByRole('article', { name: 'Opened drill' });
  }
  const goBack = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to your assigned work' }));
    });
  };
  const chosen = () =>
    Array.from(document.querySelectorAll('summary'))
      .filter((s) => /chosen for this block/.test(s.textContent ?? ''))
      .map((s) => s.textContent as string);
  const openLevels = () =>
    Array.from(document.querySelectorAll('details'))
      .filter((d) => d.open && d.querySelector(':scope > summary')?.textContent?.match(/\((A|B|C)\)|^[A-C]\b/))
      .map((d) => d.querySelector(':scope > summary')?.textContent ?? '');

  afterEach(() => jest.restoreAllMocks());

  describe('item 1: the level the coach picked', () => {
    test('two steps of one workout open at their own levels', async () => {
      start(newWorld());
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });

      await openDrillOf('Jab Ladder');
      expect(chosen()).toHaveLength(1);
      expect(chosen()[0]).toMatch(/\(A\)/);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/\(A\)/);

      await goBack();
      await openDrillOf('Body Sparring');
      expect(chosen()).toHaveLength(1);
      expect(chosen()[0]).toMatch(/\(C\)/);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/\(C\)/);
    });

    test('a step with no level opens at the starting level and chooses nothing', async () => {
      start(newWorld());
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await openDrillOf('Skip Rope');
      expect(chosen()).toEqual([]);
      expect(openLevels()).toHaveLength(1);
      expect(openLevels()[0]).toMatch(/where to start/);
    });

    test('a step keeps its own level and words, whatever level its assignment carries', async () => {
      start({ ...newWorld(), items: ITEMS.map((item) => ({ ...item, demand_level: 'C' })) });
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      expect((await cardOfDrill('Skip Rope')).textContent).not.toContain('Scale:');
      await openDrillOf('Skip Rope');
      expect(openLevels()).toEqual([expect.stringMatching(/where to start/)]);
      expect(screen.getByRole('article', { name: 'Opened drill' }).textContent).not.toMatch(/set for this drill|Drill's contact level/);
      await goBack();
      await openDrillOf('Jab Ladder');
      expect(chosen()).toEqual([expect.stringMatching(/\(A\)/)]);
      await goBack();
      // The drill in no workout is issued at its assignment's level.
      await openDrillOf('Heavy Bag');
      expect([chosen(), openLevels()]).toEqual([[], [expect.stringMatching(/\(C\) · set for this drill/)]]);
    });

    test('a drill opened from outside any workout opens at the starting level', async () => {
      start(newWorld());
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await openDrillOf('Heavy Bag');
      expect(chosen()).toEqual([]);
      expect(openLevels()[0]).toMatch(/where to start/);
    });
  });

  describe('item 2: a saved log the screen has not read back', () => {
    const SAVED = 'Your log is saved. The numbers on this page have not been read again yet.';
    const TOTALS = 'These totals have not been read again since your log.';

    async function saveLogOn(name: string) {
      const card = await cardOfDrill(name);
      fireEvent.click(within(card).getByRole('button', { name: 'Log completion' }));
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Save log' }));
      });
      return card;
    }
    const comeBack = async () => {
      await act(async () => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        await new Promise((r) => setTimeout(r, 1100));
        document.dispatchEvent(new Event('visibilitychange'));
      });
    };

    test('a failed re-read after a saved log says the log is saved, with one Try again, and never says it did not save', async () => {
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');

      w.gaps = async () => json({}, 500);
      const card = await saveLogOn('Jab Ladder');

      expect(await within(card).findByText(SAVED)).toBeTruthy();
      expect(within(card).getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
      expect(screen.getByText(TOTALS)).toBeTruthy();
      expect(screen.queryByText(/did not save/)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      // Only the drill that was logged says it.
      const other = await cardOfDrill('Body Sparring');
      expect(within(other).queryByText(SAVED)).toBeNull();

      w.gaps = async () => json({ items: [] });
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
      });
      await waitFor(() => expect(screen.queryByText(SAVED)).toBeNull());
      expect(screen.queryByText(TOTALS)).toBeNull();
    });

    test('a failed read from coming back to the page, with no log waiting, stays quiet', async () => {
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');
      const reads = w.gapReads;
      w.gaps = async () => json({}, 500);
      await comeBack();
      await waitFor(() => expect(w.gapReads).toBeGreaterThan(reads));
      expect(screen.queryByText(SAVED)).toBeNull();
      expect(screen.queryByText(TOTALS)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    test('two logs on two drills before a good read: each card says it', async () => {
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');
      w.gaps = async () => json({}, 500);
      const first = await saveLogOn('Jab Ladder');
      await within(first).findByText(SAVED);
      const second = await saveLogOn('Body Sparring');
      await within(second).findByText(SAVED);
      expect(within(await cardOfDrill('Jab Ladder')).getByText(SAVED)).toBeTruthy();
      expect(screen.getAllByText(SAVED)).toHaveLength(2);

      w.gaps = async () => json({ items: [] });
      await act(async () => {
        fireEvent.click(within(second).getByRole('button', { name: 'Try again' }));
      });
      await waitFor(() => expect(screen.queryAllByText(SAVED)).toHaveLength(0));
    });

    test('only the logged drill\'s history failing says so in its own words and shows no totals line; the whole read failing says the wider words; each move is made by the next read', async () => {
      const HISTORY_ONLY = 'Your log is saved. Your history for this drill has not been read again yet.';
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');

      // Case 1: gaps and the list read; only this drill's history did not.
      w.historyFails.add('a1');
      let card = await saveLogOn('Jab Ladder');
      expect(await within(card).findByText(HISTORY_ONLY)).toBeTruthy();
      expect(screen.queryByText(SAVED)).toBeNull();
      expect(screen.queryByText(TOTALS)).toBeNull();
      expect(within(card).getAllByRole('button', { name: 'Try again' })).toHaveLength(1);

      // Move back: a later whole re-read fails.
      w.gaps = async () => json({}, 500);
      await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try again' })); });
      card = await cardOfDrill('Jab Ladder');
      expect(await within(card).findByText(SAVED)).toBeTruthy();
      expect(screen.queryByText(HISTORY_ONLY)).toBeNull();
      expect(screen.getByText(TOTALS)).toBeTruthy();

      // Move forward: a retry reads everything except that history.
      w.gaps = async () => json({ items: [] });
      await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try again' })); });
      card = await cardOfDrill('Jab Ladder');
      expect(await within(card).findByText(HISTORY_ONLY)).toBeTruthy();
      expect(screen.queryByText(SAVED)).toBeNull();
      expect(screen.queryByText(TOTALS)).toBeNull();

      // And the history reads: both go.
      w.historyFails.clear();
      await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Try again' })); });
      await waitFor(() => expect(screen.queryByText(HISTORY_ONLY)).toBeNull());
    });

    test("the logged drill's own history failing while the rest reads keeps one sentence, not two", async () => {
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');
      w.historyFails.add('a1');
      const card = await saveLogOn('Jab Ladder');

      const HISTORY_LINE = 'Your log is saved. Your history for this drill has not been read again yet.';
      expect(await within(card).findByText(HISTORY_LINE)).toBeTruthy();
      expect(within(card).queryByTestId('history-unreadable')).toBeNull();
      expect(within(card).getAllByRole('button', { name: 'Try again' })).toHaveLength(1);

      // A drill nobody logged on still says its own history did not load.
      w.historyFails.add('a2');
      await comeBack();
      await waitFor(() => expect(within(screen.getByText('Body Sparring').closest(CARD) as HTMLElement).queryByTestId('history-unreadable')).toBeTruthy());
      expect(within(await cardOfDrill('Jab Ladder')).getByText(HISTORY_LINE)).toBeTruthy();

      w.historyFails.clear();
      await act(async () => {
        fireEvent.click(within(await cardOfDrill('Jab Ladder')).getByRole('button', { name: 'Try again' }));
      });
      await waitFor(() => expect(screen.queryByText(HISTORY_LINE)).toBeNull());
      expect(screen.queryByTestId('history-unreadable')).toBeNull();
    });

    test('a return to the page that replaces the retry leaves the button usable, whether that read answers or fails', async () => {
      const w = newWorld();
      start(w);
      await act(async () => { render(<AthleteProgressionIntelligencePage />); });
      await cardOfDrill('Jab Ladder');
      w.gaps = async () => json({}, 500);
      const card = await saveLogOn('Jab Ladder');
      await within(card).findByText(SAVED);

      // The retry's read never answers; the return replaces it with one that fails.
      w.gaps = () => new Promise<Response>(() => {});
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
      });
      expect((within(card).getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(true);
      w.gaps = async () => json({}, 500);
      await comeBack();
      await waitFor(() =>
        expect((within(card).getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false),
      );
      expect(within(card).getByText(SAVED)).toBeTruthy();

      // And when the replacing read answers, the line goes.
      w.gaps = () => new Promise<Response>(() => {});
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
      });
      w.gaps = async () => json({ items: [] });
      await comeBack();
      await waitFor(() => expect(screen.queryByText(SAVED)).toBeNull());
    });
  });
});
