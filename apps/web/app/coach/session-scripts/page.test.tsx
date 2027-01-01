/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachSessionScriptsPage from './page';
import { REQUIRES_FLOOR_VALIDATION_PROVENANCE } from '@/src/lib/drillFloorValidation';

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

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));
// Lane U2-6a: a start opens the class screen through the router. ONE router object for the whole
// file (AGENT_KERNEL.md: a fresh object per render can loop with the role-session store).
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useRouter: () => mockRouter }));
// The finished-sessions list (F-067) has its own route read and its own suite
// (finishedSessions.test.tsx); here it is a marker, so these tests keep owning every fetch.
jest.mock('@/components/FinishedSessions', () => ({
  __esModule: true,
  default: () => <div data-testid="finished-sessions" />,
}));

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const FRIDAY = {
  script_id: 'scr-friday',
  name: 'Friday sparring',
  discipline: 'boxing',
  theme: 'Perception -> Decision -> Composure',
  phase: 'sharpening',
  day_of_week: 'friday',
  total_minutes: 60,
  contact_structure: 'split_non_contact_then_contact',
  authoring_state: 'in_use',
};

const TUESDAY = { ...FRIDAY, script_id: 'scr-tuesday', name: 'Tuesday technical', day_of_week: 'tuesday' };

function detail(overrides: Record<string, unknown> = {}) {
  return {
    ...FRIDAY,
    reset_protocol: 'Hands down, feet still, one breath.',
    coach_priorities: 'Safety, control of the room, then the lesson.',
    blocks: [
      {
        block_id: 'blk-1',
        block_order: 1,
        start_offset_min: 0,
        end_offset_min: 10,
        block_label: 'Arrival and wraps',
        what_to_say: null,
        what_to_explain: null,
        what_to_watch: null,
        what_to_fix: null,
        block_kind: 'arrival',
        drill_id: null,
        scale_level: null,
        contact_level: 'none',
      },
      {
        block_id: 'blk-2',
        block_order: 2,
        start_offset_min: 10,
        end_offset_min: 25,
        block_label: 'Add slip and visual response',
        what_to_say: 'Eyes on the chest, not the glove.',
        what_to_explain: 'Slipping is a decision, not a flinch.',
        what_to_watch: 'Chin lifting on the second slip.',
        what_to_fix: null,
        block_kind: 'drill_round',
        drill_id: 'drl-1',
        scale_level: 'B',
        contact_level: 'light_technical',
      },
    ],
    renderings: [{ rendering_id: 'ren-1', format: 'cheat_sheet' }],
    ...overrides,
  };
}

/**
 * A drill as GET /api/pilot/drill-library?drill_id= answers a coach (the author shape), for the
 * lane U2-6e fallback: a plan line left empty shows the linked drill's text.
 */
function libraryDrill(overrides: Record<string, unknown> = {}) {
  return {
    drill_id: 'drl-1',
    name: 'Slip drill',
    discipline: 'boxing',
    category: 'defense',
    difficulty: 'beginner',
    version: 1,
    active: true,
    superseded_at: null,
    purpose: '',
    standard_setup: '',
    execution: '',
    what_good_looks_like: '',
    what_bad_looks_like: '',
    common_errors: '',
    corrections: '',
    contact_level: 'light_technical',
    requires_coach_authorization: false,
    cues: [],
    scale_levels: [],
    stop_rules: [],
    universal_stop_rules: [],
    secondary_skills: [],
    grounding_claim_ids: [],
    field_drafts: { cues: false, what_good_looks_like: false, what_bad_looks_like: false, corrections: false },
    ...overrides,
  };
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

/** A live row of pilot.session_script_runs as the runs GET returns it. */
function liveRunRow(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    run_id: 'ssrun_1',
    script_id: 'scr-friday',
    script_version: 1,
    activity_id: null,
    delivered_by_account_id: 'acct_coach_1',
    delivered_on: '2026-08-14',
    athletes_present: null,
    blocks_completed: null,
    reset_protocol_used: false,
    deviation_note: '',
    what_worked: '',
    what_did_not: '',
    created_at: '2026-08-14T22:00:00.000Z',
    run_state: 'in_progress',
    started_at: '2026-08-14T22:00:00.000Z',
    ended_at: null,
    current_block_id: 'blk-1',
    paused_at: null,
    paused_seconds: 0,
    elapsed_seconds: 60,
    is_paused: false,
    ...overrides,
  };
}

/**
 * Routes the three surfaces the page can call. Order matters: the runs URLs
 * contain '/api/pilot/session-scripts' too, so they are matched first.
 */
function routedFetch(handlers: {
  runsGet?: () => Response;
  runsHistory?: (url: string) => Response;
  runsPost?: (body: Record<string, unknown>) => Response;
  runPatch?: (body: Record<string, unknown>) => Response;
  scripts?: (url: string) => Response;
}) {
  return mockFetch((url, init) => {
    if (url.includes('/api/pilot/session-scripts/runs/')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (handlers.runPatch) return handlers.runPatch(body);
      throw new Error(`Unexpected PATCH: ${url}`);
    }
    if (url.includes('/api/pilot/session-scripts/runs')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (handlers.runsPost) return handlers.runsPost(body);
        throw new Error(`Unexpected runs POST: ${url}`);
      }
      if (url.includes('script_id=')) {
        return handlers.runsHistory ? handlers.runsHistory(url) : jsonResponse({ runs: [] });
      }
      return handlers.runsGet ? handlers.runsGet() : jsonResponse({ run: null });
    }
    if (handlers.scripts) return handlers.scripts(url);
    return url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [FRIDAY] });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('coach session plans page', () => {
  it("shows the gym's finished sessions while no session is live, and not over a live one (F-067)", async () => {
    routedFetch({ runsGet: () => jsonResponse({ run: null }) });
    const { unmount } = render(<CoachSessionScriptsPage />);
    expect(await screen.findByText('Friday sparring')).toBeInTheDocument();
    expect(screen.getByTestId('finished-sessions')).toBeInTheDocument();
    unmount();

    routedFetch({ runsGet: () => jsonResponse({ run: liveRunRow() }) });
    render(<CoachSessionScriptsPage />);
    expect(await screen.findByRole('heading', { name: 'A class is running' })).toBeInTheDocument();
    expect(screen.queryByTestId('finished-sessions')).not.toBeInTheDocument();
  });

  it('lists the scripts returned by the route', async () => {
    mockFetch(() => jsonResponse({ scripts: [FRIDAY, TUESDAY] }));

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('Friday sparring')).toBeInTheDocument();
    expect(screen.getByText('Tuesday technical')).toBeInTheDocument();
  });

  // WEEKONE-1 PR b: a plan's contact in words from its blocks' own levels. Week 1 Monday, one light
  // technical block of seven, is stored as 'contact'; an imported plan with no levels keeps its words.
  it('says the highest contact level and how many blocks hold it, or the stored words where no block says', async () => {
    mockFetch(() => jsonResponse({ scripts: [
      { ...FRIDAY, contact_structure: 'contact', block_contact_levels: ['none', 'none', 'none', 'light_technical', 'none', 'none', 'none'] },
      { ...TUESDAY, contact_structure: 'contact', block_contact_levels: [] },
    ] }));

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('Light technical contact in 1 of 7 blocks')).toBeInTheDocument();
    // A plan that holds contact stays clean while the gym wears, by its blocks or by its stored words alone.
    expect(screen.getByText('Light technical contact in 1 of 7 blocks')).toHaveAttribute('data-kept');
    expect(screen.getByText('contact')).toHaveAttribute('data-kept');
    expect(screen.getByText('contact')).toBeInTheDocument();
  });

  it('reads the list from `scripts`, the key the route actually sends', async () => {
    // The drill library shipped broken for exactly this reason: the page read a
    // key the route never sent, so it rendered empty while every test passed.
    mockFetch(() => jsonResponse({ items: [FRIDAY] }));

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText(/No session plans in the list/i)).toBeInTheDocument();
  });

  it('distinguishes a failed load from an empty set of scripts', async () => {
    mockFetch(() => jsonResponse({}, false));

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByText(/not an empty set of scripts/i)).toBeInTheDocument();
  });

  it("names each plan's state in words, never as a code (F-078)", async () => {
    mockFetch(() => jsonResponse({ scripts: [FRIDAY, { ...TUESDAY, authoring_state: 'draft' }, { ...TUESDAY, script_id: 'scr-c', name: 'Coached', authoring_state: 'coach_reviewed' }] }));

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('In use')).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('Coach reviewed')).toBeInTheDocument();
    expect(screen.queryByText(/in_use|coach_reviewed|^draft$/)).not.toBeInTheDocument();
  });

  it("labels a block's template facts as the template's, and shows an old section code in words (F-078)", async () => {
    const [first, second] = detail().blocks as Array<Record<string, unknown>>;
    mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail({ blocks: [
        { ...first, what_to_say: null, what_to_explain: 'From the template: Warm-up, 3 reps' },
        { ...second, what_to_say: null, what_to_watch: null, what_to_explain: 'skill_work - 8 reps' },
      ] }) })
      : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('Warm-up, 3 reps')).toBeInTheDocument();
    expect(screen.getByText('From the template:')).toBeInTheDocument();
    expect(screen.getByText('Skill work, 8 reps')).toBeInTheDocument();
    expect(screen.queryByText(/skill_work/)).not.toBeInTheDocument();
  });

  it('marks a block whose drill is withdrawn where the coach opens the plan, and leaves the plan as it is (32D-F1)', async () => {
    const [first, second] = detail().blocks as Array<Record<string, unknown>>;
    mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail({ blocks: [{ ...first, drill_id: 'drl-gone', drill_withdrawn: true }, second] }) })
      : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('Arrival and wraps')).toBeInTheDocument();
    expect(screen.getAllByTestId('block-drill-withdrawn')).toHaveLength(1);
    expect(screen.getByTestId('block-drill-withdrawn')).toHaveTextContent('withdrawn');
    expect(screen.getByText('Add slip and visual response')).toBeInTheDocument();
  });

  it('shows block windows as minutes, never as clock times', async () => {
    mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail() })
      : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('10-25 min')).toBeInTheDocument();
    expect(screen.getByText('0-10 min')).toBeInTheDocument();
    // A script is the same script at 4:00 and at 6:30, so no wall-clock time
    // may appear anywhere in the rendered plan.
    expect(screen.queryByText(/\d:\d\d\s*(am|pm)/i)).not.toBeInTheDocument();
  });

  it('renders blocks in block_order, not in start-offset order', async () => {
    // Two blocks legitimately share a start offset (conditioning running under a
    // teaching minute). block_order is the sequence the coach runs.
    const shared = detail({
      blocks: [
        { ...detail().blocks[1], block_id: 'b-first', block_order: 1, start_offset_min: 30, end_offset_min: 45, block_label: 'Runs first' },
        { ...detail().blocks[1], block_id: 'b-second', block_order: 2, start_offset_min: 30, end_offset_min: 40, block_label: 'Runs second' },
      ],
    });
    mockFetch((url) => (url.includes('script_id') ? jsonResponse({ script: shared }) : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    /* Scoped to the block list by name. This reached for EVERY listitem on the
       page, which held only one list when it was written -- so the first
       unrelated list to arrive anywhere on the page (the work-axis foot) took
       positions 0 and 1 and the assertion read the tagline instead of the
       plan. The claim is about the order of BLOCKS, so the query says so. */
    const blocks = await screen.findByRole('list', { name: /blocks/i });
    const labels = within(blocks).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(labels[0]).toContain('Runs first');
    expect(labels[1]).toContain('Runs second');
  });

  it('says "Not written yet" for coaching fields that are null, never an empty label or a hidden line', async () => {
    // blk-2 links a drill whose corrections are not written either, so its empty Fix line has
    // nothing to fall back to (lane U2-6e) and still says "Not written yet".
    mockFetch((url) => {
      if (url.includes('/api/pilot/drill-library')) return jsonResponse({ drill: libraryDrill() });
      return url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [FRIDAY] });
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/Eyes on the chest/)).toBeInTheDocument();
    // blk-1 has all four null: all four labels, each reading "Not written yet". blk-2 has only
    // what_to_fix null: that one line says so, and its filled fields are unchanged.
    const blocks = screen.getByRole('list', { name: /blocks/i });
    const [first, second] = within(blocks).getAllByRole('listitem');
    for (const label of ['Say:', 'Explain:', 'Watch:', 'Fix:']) {
      expect(first.textContent).toContain(label);
    }
    expect(within(first).getAllByText('Not written yet')).toHaveLength(4);
    expect(await within(second).findByText('Not written yet')).toBeInTheDocument();
    expect(within(second).getAllByText('Not written yet')).toHaveLength(1);
    expect(within(second).getByText(/Eyes on the chest/)).toBeInTheDocument();
    expect(within(second).getByText(/Chin lifting/)).toBeInTheDocument();
  });

  // Lane U2-6e (Overwatch option A, Q1 = A, Q2 = A, Q4 = A, 2026-11-19).
  describe('an empty Say, Watch or Fix line shows the linked drill\'s text', () => {
    function emptyLinesDetail() {
      const base = detail();
      return {
        ...base,
        blocks: [
          base.blocks[0],
          { ...base.blocks[1], what_to_say: null, what_to_watch: null, what_to_fix: null },
        ],
      };
    }
    const SLIP_DRILL = libraryDrill({
      cues: [{ cue_text: 'Eyes on the chest', cue_family: 'eyes' }, { cue_text: 'Small slip', cue_family: 'head' }],
      what_good_looks_like: 'Head moves off the line.',
      what_bad_looks_like: 'Dropping the hands.',
      corrections: 'Bend the knees, not the waist.',
      field_drafts: { cues: true, what_good_looks_like: false, what_bad_looks_like: null, corrections: true },
    });

    async function openWith(drillAnswer: () => Response, script: unknown = emptyLinesDetail()) {
      const fetchMock = mockFetch((url) => {
        if (url.includes('/api/pilot/drill-library')) return drillAnswer();
        return url.includes('script_id') ? jsonResponse({ script }) : jsonResponse({ scripts: [FRIDAY] });
      });
      render(<CoachSessionScriptsPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
      const blocks = await screen.findByRole('list', { name: /blocks/i });
      return { fetchMock, blocks };
    }

    it('labels each drill line "From the drill", with good and bad as two Watch lines', async () => {
      const { blocks } = await openWith(() => jsonResponse({ drill: SLIP_DRILL }));
      const second = within(blocks).getAllByRole('listitem')[1];
      expect(await within(second).findByText('Eyes on the chest · Small slip')).toBeInTheDocument();
      const lines = Array.from(second.querySelectorAll('p')).map((line) => line.textContent);
      expect(lines).toEqual([
        'Say (From the drill): Eyes on the chest · Small slip ◉DRAFT, FOR COACH REVIEW',
        'Explain: Slipping is a decision, not a flinch.',
        'Watch (From the drill): Head moves off the line.',
        'What to avoid (From the drill): Dropping the hands. (draft status not checked)',
        'Fix (From the drill): Bend the knees, not the waist. ◉DRAFT, FOR COACH REVIEW',
      ]);
      // A block with no linked drill is unchanged.
      expect(within(within(blocks).getAllByRole('listitem')[0]).getAllByText('Not written yet')).toHaveLength(4);
    });

    it('a drill whose own provenance says DRAFT shows the mark where no label settles it; a non-draft label keeps none (6e follow-up)', async () => {
      const drafted = { ...SLIP_DRILL, field_provenance: REQUIRES_FLOOR_VALIDATION_PROVENANCE[0] };
      const { blocks } = await openWith(() => jsonResponse({ drill: drafted }));
      const second = within(blocks).getAllByRole('listitem')[1];
      expect(await within(second).findByText('Eyes on the chest · Small slip')).toBeInTheDocument();
      const lines = Array.from(second.querySelectorAll('p')).map((line) => line.textContent);
      expect(lines).toEqual([
        'Say (From the drill): Eyes on the chest · Small slip ◉DRAFT, FOR COACH REVIEW',
        'Explain: Slipping is a decision, not a flinch.',
        // An explicit non-draft label keeps no mark (Q9 = A on #2001).
        'Watch (From the drill): Head moves off the line.',
        // No label settled it: the drill's own provenance does (QA = B on #1991).
        'What to avoid (From the drill): Dropping the hands. ◉DRAFT, FOR COACH REVIEW',
        'Fix (From the drill): Bend the knees, not the waist. ◉DRAFT, FOR COACH REVIEW',
      ]);
      expect(within(second).queryByText(/draft status not checked/)).toBeNull();
    });

    it('the AI-draft mark is the filed badge, never the medical-stop mark (OW25-57; --locked is a medical stop only)', async () => {
      const { blocks } = await openWith(() => jsonResponse({ drill: SLIP_DRILL }));
      const marks = await within(blocks).findAllByText('DRAFT, FOR COACH REVIEW');
      expect(marks).toHaveLength(2);
      for (const mark of marks) {
        expect(mark.className).toBe('badge badge--filed ml-[var(--s2)]');
        expect(mark.outerHTML).not.toMatch(/locked/);
      }
    });

    it('reads one drill per linked block with an empty line, and none for a block whose lines are all written', async () => {
      const base = detail();
      const script = {
        ...base,
        blocks: [
          { ...base.blocks[1], what_to_fix: 'Turn the hip.' },
          { ...base.blocks[1], block_id: 'blk-3', block_order: 3, drill_id: 'drl-3', what_to_say: null },
          { ...base.blocks[1], block_id: 'blk-4', block_order: 4, drill_id: 'drl-3', what_to_watch: null },
        ],
      };
      const { fetchMock, blocks } = await openWith(() => jsonResponse({ drill: libraryDrill({ drill_id: 'drl-3', cues: [{ cue_text: 'Stay tall', cue_family: 'posture' }] }) }), script);
      expect(await within(blocks).findByText('Stay tall')).toBeInTheDocument();
      const reads = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('drill-library'));
      expect(reads).toEqual(['/api/pilot/drill-library?drill_id=drl-3']);
      expect(within(within(blocks).getAllByRole('listitem')[0]).getByText('Turn the hip.')).toBeInTheDocument();
    });

    it('a drill that could not be read says so on each empty line, never blank and never as the plan\'s own text', async () => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      const { blocks } = await openWith(() => jsonResponse({ error: 'DRILL_NOT_FOUND' }, false));
      const second = within(blocks).getAllByRole('listitem')[1];
      expect(await within(second).findAllByText("Not written yet. The drill's text could not be loaded.")).toHaveLength(3);
      expect(within(second).queryByText(/From the drill/)).not.toBeInTheDocument();
      log.mockRestore();
    });

    it('while the drill is loading, the empty lines say so', async () => {
      let answer: (response: Response) => void = () => {};
      const pending = new Promise<Response>((resolve) => { answer = resolve; });
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/pilot/drill-library')) return pending;
        return url.includes('script_id') ? jsonResponse({ script: emptyLinesDetail() }) : jsonResponse({ scripts: [FRIDAY] });
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      render(<CoachSessionScriptsPage />);
      fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
      expect(await screen.findAllByText("Loading the drill's text...")).toHaveLength(3);
      await act(async () => {
        answer(jsonResponse({ drill: SLIP_DRILL }));
      });
      expect(await screen.findByText('Bend the knees, not the waist.')).toBeInTheDocument();
      expect(screen.queryByText("Loading the drill's text...")).not.toBeInTheDocument();
    });
  });

  it('surfaces the reset protocol, which a new coach needs before any drill', async () => {
    mockFetch((url) => (url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/Hands down, feet still/)).toBeInTheDocument();
  });

  it('clears the previous plan when a different script is opened', async () => {
    mockFetch((url) => {
      if (url.includes('scr-tuesday')) return jsonResponse({ script: detail({ script_id: 'scr-tuesday', name: 'Tuesday technical', blocks: [], renderings: [] }) });
      if (url.includes('script_id')) return jsonResponse({ script: detail() });
      return jsonResponse({ scripts: [FRIDAY, TUESDAY] });
    });

    render(<CoachSessionScriptsPage />);
    const buttons = await screen.findAllByRole('button', { name: /open plan/i });
    fireEvent.click(buttons[0]);
    expect(await screen.findByText(/Eyes on the chest/)).toBeInTheDocument();

    fireEvent.click((await screen.findAllByRole('button', { name: /open plan/i }))[0]);

    // The first script's blocks must not linger under the second script's name.
    // Waiting on the second script's own settled content, not just on the first
    // one's absence -- absence alone passes during the loading frame and would
    // still pass if the new plan never arrived.
    expect(await screen.findByText(/This plan has no blocks yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/Eyes on the chest/)).not.toBeInTheDocument();
  });

  it('clears a stale detail error when another script is opened', async () => {
    let firstCall = true;
    mockFetch((url) => {
      if (url.includes('script_id')) {
        if (firstCall) { firstCall = false; return jsonResponse({}, false); }
        return jsonResponse({ script: detail() });
      }
      return jsonResponse({ scripts: [FRIDAY, TUESDAY] });
    });

    render(<CoachSessionScriptsPage />);
    const buttons = await screen.findAllByRole('button', { name: /open plan/i });
    fireEvent.click(buttons[0]);
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    fireEvent.click((await screen.findAllByRole('button', { name: /open plan/i }))[0]);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  // Lane U2-6a: the live console moved to the class screen. This page says a class is running
  // and links there; it starts nothing and mounts no console.
  it('an existing live run shows "A class is running" and the class screen link, without starting anything', async () => {
    const fetchMock = routedFetch({ runsGet: () => jsonResponse({ run: liveRunRow() }) });

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByRole('heading', { name: 'A class is running' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Class screen' })).toHaveAttribute('href', '/coach/class');
    // The browse-and-start flow is out of the way while a session is live.
    expect(screen.queryByRole('button', { name: /open plan/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Delivering now')).not.toBeInTheDocument();
    // A read only: no POST of any kind, so no second run.
    expect(fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(0);
  });

  it('a failed live-run check says a session may exist, and disables starting', async () => {
    routedFetch({ runsGet: () => jsonResponse({}, false) });

    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText(/could not be checked/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
    expect(await screen.findByRole('button', { name: /start live delivery/i })).toBeDisabled();
  });

  it('starting a delivery posts the narrow contract and opens the class screen', async () => {
    const posted: Record<string, unknown>[] = [];
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsPost: (body) => {
        posted.push(body);
        return jsonResponse({ run: liveRunRow() });
      },
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
    fireEvent.click(await screen.findByRole('button', { name: /start live delivery/i }));

    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
    // script_id only: no run_state, no started_at, no elapsed time -- the
    // server owns all three.
    expect(posted).toEqual([{ script_id: 'scr-friday' }]);
  });

  it('a script with no blocks offers no start button and says why', async () => {
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      scripts: (url) => (url.includes('script_id')
        ? jsonResponse({ script: detail({ blocks: [] }) })
        : jsonResponse({ scripts: [FRIDAY] })),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/cannot be delivered live until it has blocks/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /start live delivery/i })).not.toBeInTheDocument();
  });

  it('a start refused as already-live opens the class screen on the actual live run instead of retrying', async () => {
    let postCount = 0;
    routedFetch({
      // First GET (mount): nothing live. Second GET (recovery): the real run.
      runsGet: (() => {
        let calls = 0;
        return () => {
          calls += 1;
          return jsonResponse({ run: calls === 1 ? null : liveRunRow({ elapsed_seconds: 240 }) });
        };
      })(),
      runsPost: () => {
        postCount += 1;
        return jsonResponse({ error: 'SESSION_RUN_ALREADY_LIVE' }, false);
      },
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
    fireEvent.click(await screen.findByRole('button', { name: /start live delivery/i }));

    // ?restored=1: the class screen says it was restored, not restarted (app/coach/class/page.test.tsx).
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class?restored=1'));
    expect(postCount).toBe(1);
  });

  // FLOOR-1 (27D-F4): found live after a lost answer, so this press may have started it: not "restored".
  it('a start whose answer was lost, found live on the re-read, opens the class screen without ?restored=1', async () => {
    let postCount = 0;
    routedFetch({
      runsGet: (() => {
        let calls = 0;
        return () => {
          calls += 1;
          return jsonResponse({ run: calls === 1 ? null : liveRunRow({ elapsed_seconds: 5 }) });
        };
      })(),
      runsPost: () => {
        postCount += 1;
        return jsonResponse(null, false);
      },
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
    fireEvent.click(await screen.findByRole('button', { name: /start live delivery/i }));

    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
    expect(mockRouter.push).not.toHaveBeenCalledWith('/coach/class?restored=1');
    expect(postCount).toBe(1);
  });

  it('a start refused as superseded shows the route\'s plain message, not the code', async () => {
    const message = 'This plan has been replaced by a newer version, so no session was started. Reload the list and start the current version.';
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsPost: () => jsonResponse({ error: 'SESSION_SCRIPT_SUPERSEDED', message }, false),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));
    fireEvent.click(await screen.findByRole('button', { name: /start live delivery/i }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/SESSION_SCRIPT_SUPERSEDED/)).not.toBeInTheDocument();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  // The settled-run notice moved with the console to the class screen (app/coach/class/page.test.tsx).
  // A plan's delivery history is read when the plan is opened, so a class run elsewhere shows there.

  it('opening a plan shows its past deliveries with only the recorded fields', async () => {
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsHistory: () => jsonResponse({
        runs: [
          liveRunRow({
            run_id: 'ssrun_done',
            run_state: 'completed',
            delivered_on: '2026-08-12',
            blocks_completed: 6,
            athletes_present: 9,
            reset_protocol_used: true,
            what_worked: 'Slip line clicked.',
            what_did_not: '',
          }),
          liveRunRow({
            run_id: 'ssrun_cut',
            run_state: 'abandoned',
            delivered_on: '2026-08-13',
            deviation_note: 'Storm cleared the room.',
          }),
          // A row from before live tracking: run_state is honestly null.
          liveRunRow({ run_id: 'ssrun_old', run_state: null, delivered_on: '2026-07-01', athletes_present: null }),
        ],
      }),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Abandoned')).toBeInTheDocument();
    expect(screen.getByText('Recorded before live delivery tracking')).toBeInTheDocument();
    expect(screen.getByText('Aug 12, 2026')).toBeInTheDocument();
    expect(screen.getByText(/6 blocks completed\. 9 athletes present\. Reset protocol used\./)).toBeInTheDocument();
    expect(screen.getByText('Slip line clicked.')).toBeInTheDocument();
    expect(screen.getByText('Storm cleared the room.')).toBeInTheDocument();
    // Empty notes and null counts are omitted, never rendered as blanks or zeroes.
    expect(screen.queryByText(/Did not:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 athletes present/)).not.toBeInTheDocument();
  });

  it('a past delivery with one block and one athlete says so in the singular', async () => {
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsHistory: () => jsonResponse({
        runs: [
          liveRunRow({
            run_id: 'ssrun_one',
            run_state: 'completed',
            delivered_on: '2026-12-13',
            blocks_completed: 1,
            athletes_present: 1,
          }),
        ],
      }),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/^1 block completed\. 1 athlete present\.\s*$/)).toBeInTheDocument();
    expect(screen.queryByText(/1 blocks completed|1 athletes present/)).not.toBeInTheDocument();
  });

  it('an undelivered plan says so, distinctly from a failed history read', async () => {
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsHistory: () => jsonResponse({ runs: [] }),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/No deliveries recorded for this plan yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Deliveries may exist that are not shown/)).not.toBeInTheDocument();
  });

  it('a failed history read admits it, and never renders as "never delivered"', async () => {
    routedFetch({
      runsGet: () => jsonResponse({ run: null }),
      runsHistory: () => jsonResponse({}, false),
    });

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText(/Deliveries may exist that are not shown/)).toBeInTheDocument();
    expect(screen.queryByText(/No deliveries recorded for this plan yet/)).not.toBeInTheDocument();
    // The plan itself still rendered -- the two reads fail independently.
    expect(screen.getByText('10-25 min')).toBeInTheDocument();
  });

  it('requests the script detail with the script id encoded', async () => {
    const fetchMock = mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail() })
      : jsonResponse({ scripts: [{ ...FRIDAY, script_id: 'scr/with space' }] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`script_id=${encodeURIComponent('scr/with space')}`),
        expect.anything(),
      );
    });
  });
});

// Issue #1523 (Jason 2026-10-12, "A: Yes, allow a plain session"): a session needs no plan.
describe('a plain session', () => {
  const plainRow = () => liveRunRow({ script_id: null, script_version: null, current_block_id: null });

  it('a gym with no scripts can start one, and it goes live straight away', async () => {
    const posts: Array<Record<string, unknown>> = [];
    routedFetch({
      scripts: (url) => (url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [] })),
      runsPost: (body) => {
        posts.push(body);
        return jsonResponse({ run: plainRow() });
      },
    });
    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('No session plans in the list.')).toBeInTheDocument();
    const start = await screen.findByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);

    // Lane U2-6a (Overwatch Q5 = A): the session opens on the class screen.
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
    expect(posts).toEqual([{}]);
  });

  it('is offered beside the scripts when the gym has some', async () => {
    routedFetch({});
    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('Friday sparring')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a plain session' })).toBeInTheDocument();
  });
});

it('a double tap on Start a plain session starts one session', async () => {
  const posts: Array<Record<string, unknown>> = [];
  let finish: ((value: Response) => void) | null = null;
  routedFetch({});
  const base = global.fetch;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/session-scripts/runs') && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Promise<Response>((resolve) => { finish = resolve; });
    }
    return base(input, init);
  }) as unknown as typeof fetch;
  render(<CoachSessionScriptsPage />);

  const start = await screen.findByRole('button', { name: 'Start a plain session' });
  await waitFor(() => expect(start).not.toBeDisabled());
  // Both taps land before React re-renders, as a real double tap can.
  await act(async () => {
    fireEvent.click(start);
    fireEvent.click(start);
  });
  await act(async () => {
    finish?.(jsonResponse({ run: liveRunRow({ script_id: null, script_version: null, current_block_id: null }) }));
  });

  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(posts).toEqual([{}]);
});

it('a failed plain start says so beside its button', async () => {
  routedFetch({
    scripts: (url) => (url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [] })),
    runsPost: () => jsonResponse({ error: 'boom' }, false),
  });
  render(<CoachSessionScriptsPage />);

  const start = await screen.findByRole('button', { name: 'Start a plain session' });
  await waitFor(() => expect(start).not.toBeDisabled());
  fireEvent.click(start);

  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// MAKING AND EDITING A PLAN (lane L1). The form's own behaviour is in
// SessionScriptEditor.test.tsx; these pin what the PAGE does around it.
// ---------------------------------------------------------------------------
describe('a coach-made plan', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  /** The page's reads, plus the plan PATCH (which routedFetch has no slot for). */
  function editingFetch(patch: (body: Record<string, unknown>) => Response) {
    const patches: Array<Record<string, unknown>> = [];
    const fetchMock = mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        if (init?.method === 'POST') return jsonResponse({ run: liveRunRow(JSON.parse(String(init.body))) });
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push(body);
        return patch(body);
      }
      return url.includes('script_id') ? jsonResponse({ script: detail({ version: 1 }) }) : jsonResponse({ scripts: [FRIDAY] });
    });
    const urls = () => fetchMock.mock.calls.map((call) => String(call[0]));
    const listReads = () => urls().filter((url) => url === '/api/pilot/session-scripts').length - patches.length;
    return { patches, urls, listReads };
  }

  async function openAndEdit() {
    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
    await screen.findByText('Arrival and wraps');
    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    return screen.findByRole('form', { name: 'Edit plan' });
  }

  it('a gym with no scripts is pointed at workout templates, where one is made', async () => {
    routedFetch({ scripts: () => jsonResponse({ scripts: [] }) });
    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('No session plans in the list.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Workout templates' })).toHaveAttribute('href', '/coach/workout-templates');
  });

  it('a link that names a script opens that plan on arrival', async () => {
    window.history.replaceState(null, '', '/coach/session-scripts?script=scr-friday');
    const fetchMock = routedFetch({});
    render(<CoachSessionScriptsPage />);

    expect(await screen.findByText('Arrival and wraps')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map((call) => String(call[0])))
      .toContain('/api/pilot/session-scripts?script_id=scr-friday');
    // Used once and taken out of the address: an edit can replace that script
    // with a newer version, and a reload must not reopen the old one.
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/coach/session-scripts');
  });

  it('editing puts the start button away, and Cancel brings the stored plan back unsent', async () => {
    const { patches } = editingFetch(() => jsonResponse({}));
    await openAndEdit();

    // What Start would start is the stored plan, not the one being typed.
    expect(screen.queryByRole('button', { name: 'Start live delivery' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Session blocks, in the order they run' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('form', { name: 'Edit plan' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start live delivery' })).toBeInTheDocument();
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
    expect(patches).toEqual([]);
  });

  it('a plan nobody has delivered is saved where it is: "Saved.", the saved plan on screen, the list re-read', async () => {
    const saved = detail({ version: 1, name: 'Friday sparring, longer' });
    saved.blocks[0] = { ...saved.blocks[0], block_label: 'Arrival, wraps and rope', end_offset_min: 12 };
    const { patches, listReads } = editingFetch(() => jsonResponse({ outcome: 'updated', script: saved }));
    const form = await openAndEdit();
    expect(listReads()).toBe(1);

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    expect(screen.getByRole('heading', { name: 'Friday sparring, longer' })).toBeInTheDocument();
    expect(screen.getByText('Arrival, wraps and rope')).toBeInTheDocument();
    expect(screen.getByText('0-12 min')).toBeInTheDocument();
    expect(patches).toHaveLength(1);
    expect(patches[0].script_id).toBe('scr-friday');
    await waitFor(() => expect(listReads()).toBe(2));
  });

  it.each([
    ['removal', /Because a block was removed, your changes were saved as version 2\. The earlier version is kept as it was\./],
    ['run', /This plan has been delivered before, so your changes were saved as version 2\./],
  ])('a new version because of %s says the true reason', async (because, sentence) => {
    const saved = detail({ script_id: 'scr-friday-v2', version: 2 });
    editingFetch(() => jsonResponse({ outcome: 'new_version', because, script: saved }));
    const form = await openAndEdit();

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent(sentence);
    if (because === 'removal') expect(notice).not.toHaveTextContent(/delivered before/);
  });

  it('a new version with no reason given says only what is true: saved as the next version, the earlier one kept', async () => {
    const saved = detail({ script_id: 'scr-friday-v2', version: 2 });
    editingFetch(() => jsonResponse({ outcome: 'new_version', script: saved }));
    const form = await openAndEdit();

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('Your changes were saved as version 2. The earlier version is kept as it was.');
    expect(notice).not.toHaveTextContent(/delivered before/);
    expect(notice).not.toHaveTextContent(/removed/);
  });

  it('a delivered plan is saved as a new version: the page says so, opens that version and starts it', async () => {
    const saved = detail({ script_id: 'scr-friday-v2', version: 2 });
    const { urls } = editingFetch(() => jsonResponse({ outcome: 'new_version', because: 'run', script: saved }));
    const form = await openAndEdit();

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('This plan has been delivered before, so your changes were saved as version 2.');
    expect(notice).toHaveTextContent('The sessions already delivered keep the version they ran.');
    // Its history is read under the new version's id (the read follows the lineage).
    await waitFor(() => expect(urls()).toContain('/api/pilot/session-scripts/runs?script_id=scr-friday-v2'));

    // The plan on screen is the new version, so that is the one Start starts.
    const start = screen.getByRole('button', { name: 'Start live delivery' });
    await waitFor(() => expect(start).not.toBeDisabled());
    const before = (global.fetch as jest.Mock).mock.calls.length;
    fireEvent.click(start);
    await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThan(before));
    const startCall = (global.fetch as jest.Mock).mock.calls
      .find((call) => String(call[0]).endsWith('/session-scripts/runs') && call[1]?.method === 'POST');
    expect(JSON.parse(String(startCall[1].body))).toEqual({ script_id: 'scr-friday-v2' });
  });

  it('a save that changed nothing says so and does not re-read the list', async () => {
    const { listReads } = editingFetch(() => jsonResponse({ outcome: 'unchanged', script: detail({ version: 1 }) }));
    const form = await openAndEdit();

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Nothing was changed, so nothing was saved.');
    expect(listReads()).toBe(1);
  });

  it('opening another plan drops the notice of the last save', async () => {
    const fetchMock = mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') return jsonResponse({ outcome: 'updated', script: detail({ version: 1 }) });
      if (url.includes('script_id=scr-tuesday')) return jsonResponse({ script: detail({ ...TUESDAY, version: 1 }) });
      return url.includes('script_id') ? jsonResponse({ script: detail({ version: 1 }) }) : jsonResponse({ scripts: [FRIDAY, TUESDAY] });
    });
    render(<CoachSessionScriptsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open plan' }))[0]);
    await screen.findByText('Arrival and wraps');
    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save plan' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');

    fireEvent.click(screen.getByRole('button', { name: 'Open plan' }));

    await screen.findByRole('heading', { name: 'Tuesday technical' });
    expect(screen.queryByRole('status')).toBeNull();
    const patches = fetchMock.mock.calls.filter((call) => call[1]?.method === 'PATCH');
    expect(patches).toHaveLength(1);
  });

  it('while a save is running no other plan can be opened and no session started: the answer lands on the plan it was for', async () => {
    let finish: ((value: Response) => void) | null = null;
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') return new Promise<Response>((resolve) => { finish = resolve; }) as unknown as Response;
      return url.includes('script_id') ? jsonResponse({ script: detail({ version: 1 }) }) : jsonResponse({ scripts: [FRIDAY, TUESDAY] });
    });
    render(<CoachSessionScriptsPage />);
    const plain = await screen.findByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(plain).not.toBeDisabled());
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open plan' }))[0]);
    await screen.findByText('Arrival and wraps');
    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Save plan' }));

    await screen.findByRole('button', { name: 'Saving…' });
    expect(screen.getByRole('button', { name: 'Open plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Showing plan' })).toBeDisabled();
    expect(plain).toBeDisabled();

    await act(async () => {
      finish?.(jsonResponse({ outcome: 'updated', script: detail({ version: 1, name: 'Friday sparring, saved' }) }));
    });
    expect(await screen.findByRole('heading', { name: 'Friday sparring, saved' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open plan' })).not.toBeDisabled());
    expect(plain).not.toBeDisabled();
  });

  it('a save whose answer cannot be read says it was saved and closes the plan, which is now out of date', async () => {
    const { listReads } = editingFetch(() => ({ ok: true, json: async () => { throw new Error('unreadable'); } }) as unknown as Response);
    const form = await openAndEdit();

    fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));

    expect(await screen.findByText('The plan was saved, but the answer could not be read here. Open it from the list to see it.')).toBeInTheDocument();
    expect(screen.queryByText('Arrival and wraps')).toBeNull();
    expect(screen.queryByRole('form', { name: 'Edit plan' })).toBeNull();
    await waitFor(() => expect(listReads()).toBe(2));
  });

  // App Overwatch, A, on #2199: opening a plan or starting a session used to put the form away and lose
  // its changes without a word. While the editor is open both are disabled, and the page says why.
  it('while a plan is being edited no plan can be opened and no session started; Cancel and Save bring them back', async () => {
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') return jsonResponse({ outcome: 'updated', script: detail({ version: 1 }) });
      return url.includes('script_id') ? jsonResponse({ script: detail({ version: 1 }) }) : jsonResponse({ scripts: [FRIDAY, TUESDAY] });
    });
    render(<CoachSessionScriptsPage />);
    const plain = await screen.findByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(plain).not.toBeDisabled());
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open plan' }))[0]);
    await screen.findByText('Arrival and wraps');
    const sentence = 'Save or cancel your changes to open another plan or start a class.';
    const closed = () => {
      expect(screen.getByRole('button', { name: 'Open plan' })).not.toBeDisabled();
      expect(screen.getByRole('button', { name: 'Showing plan' })).not.toBeDisabled();
      expect(plain).not.toBeDisabled();
      expect(screen.queryByText(sentence)).toBeNull();
    };
    closed();

    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    await screen.findByRole('form', { name: 'Edit plan' });
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Showing plan' })).toBeDisabled();
    expect(plain).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    closed();

    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save plan' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
    closed();
  });
});

// ---------------------------------------------------------------------------
// RETIRING A PLAN, AND BRINGING ONE BACK (lane L1, item H). A retired plan is
// kept and left out of the list; nothing is deleted.
// ---------------------------------------------------------------------------
describe('retiring a plan', () => {
  const READ_AT = '2026-10-13T15:00:00.000Z';
  const stored = (overrides: Record<string, unknown> = {}) => detail({ version: 1, updated_at: READ_AT, ...overrides });

  /** The page's reads plus the PATCH; `opened` is what the detail read returns. */
  function retireFetch(patch: (body: Record<string, unknown>) => Response | Promise<Response>, opened = stored()) {
    const patches: Array<Record<string, unknown>> = [];
    const fetchMock = mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push(body);
        return patch(body) as Response;
      }
      return url.includes('script_id=') ? jsonResponse({ script: opened }) : jsonResponse({ scripts: [FRIDAY] });
    });
    const listUrls = () => fetchMock.mock.calls
      .filter((call) => (call[1]?.method ?? 'GET') === 'GET')
      .map((call) => String(call[0]))
      .filter((url) => url === '/api/pilot/session-scripts' || url.startsWith('/api/pilot/session-scripts?include_retired'));
    return { patches, listUrls };
  }

  async function openPlan() {
    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
    await screen.findByText('Arrival and wraps');
  }

  const refusal = (status: number, body: unknown) => ({ ok: false, status, json: async () => body }) as Response;

  /** Jason, "A: Add a confirm" (lane U2-6a): Retire this plan asks first; this answers yes. */
  function confirmRetire() {
    fireEvent.click(screen.getByRole('button', { name: 'Retire this plan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, retire it' }));
  }

  it('Retire this plan asks "Retire this plan?" first; Keep it sends nothing and leaves the plan as it was', async () => {
    const { patches } = retireFetch(() => jsonResponse({ outcome: 'retired', script: stored({ authoring_state: 'retired' }) }));
    await openPlan();

    fireEvent.click(screen.getByRole('button', { name: 'Retire this plan' }));
    expect(screen.getByText('Retire this plan? It leaves the plan list. It is kept, and you can bring it back.')).toBeInTheDocument();
    expect(patches).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('button', { name: 'Yes, retire it' })).toBeNull();
    expect(screen.queryByText(/Retire this plan\?/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retire this plan' })).toBeInTheDocument();
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
    // Nothing was sent, now or after a moment.
    await act(async () => {});
    expect(patches).toEqual([]);
  });


  it('an open "Retire this plan?" is put away by Edit, and does not come back when the edit is cancelled', async () => {
    const { patches } = retireFetch(() => jsonResponse({ outcome: 'retired', script: stored({ authoring_state: 'retired' }) }));
    await openPlan();
    fireEvent.click(screen.getByRole('button', { name: 'Retire this plan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Retire this plan' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, retire it' })).toBeNull();
    expect(patches).toEqual([]);
  });

  it('Retire this plan sends the plan and the state it was read in, closes it, and says it is kept', async () => {
    const { patches, listUrls } = retireFetch(() => jsonResponse({ outcome: 'retired', script: stored({ authoring_state: 'retired' }) }));
    await openPlan();
    expect(listUrls()).toHaveLength(1);

    confirmRetire();

    // Announced, and true whether or not retired plans are being shown.
    expect(await screen.findByRole('status')).toHaveTextContent('Friday sparring is retired. It is kept, and is left out of the list unless retired plans are shown.');
    expect(patches).toEqual([{ script_id: 'scr-friday', expected_updated_at: READ_AT, retired: true }]);
    // The plan on screen was the one from before, so it is closed; the list is read again.
    expect(screen.queryByText('Arrival and wraps')).toBeNull();
    await waitFor(() => expect(listUrls()).toHaveLength(2));
  });

  it('Show retired plans reads the list again with retired ones, and Hide reads it without', async () => {
    const { listUrls } = retireFetch(() => jsonResponse({}));
    render(<CoachSessionScriptsPage />);
    await screen.findByText('Friday sparring');
    // The label says what pressing it does; there is no pressed state on top of a label that flips.
    const toggle = screen.getByRole('button', { name: 'Show retired plans' });
    expect(toggle).not.toHaveAttribute('aria-pressed');

    fireEvent.click(toggle);

    await waitFor(() => expect(listUrls()).toEqual([
      '/api/pilot/session-scripts',
      '/api/pilot/session-scripts?include_retired=true',
    ]));
    const hide = screen.getByRole('button', { name: 'Hide retired plans' });

    fireEvent.click(hide);

    await waitFor(() => expect(listUrls()).toHaveLength(3));
    expect(listUrls()[2]).toBe('/api/pilot/session-scripts');
  });

  it('a retired plan can be read and offers one thing, bringing it back; Start and Edit return with it', async () => {
    const { patches } = retireFetch(
      () => jsonResponse({ outcome: 'brought_back', script: stored({ authoring_state: 'coach_reviewed', updated_at: '2026-10-13T16:00:00.000Z' }) }),
      stored({ authoring_state: 'retired' }),
    );
    await openPlan();

    expect(screen.getByText('This plan is retired. It is kept, and is left out of the list unless retired plans are shown.')).toBeInTheDocument();
    // No control whose answer could only be "not while retired".
    expect(screen.queryByRole('button', { name: 'Start live delivery' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit minutes and titles' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retire this plan' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Bring this plan back' }));

    expect(await screen.findByRole('status')).toHaveTextContent('This plan is back in the list.');
    expect(patches).toEqual([{ script_id: 'scr-friday', expected_updated_at: READ_AT, retired: false }]);
    expect(screen.getByRole('button', { name: 'Start live delivery' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit minutes and titles' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bring this plan back' })).toBeNull();
    // The plan stays open on what the server answered.
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
  });

  it.each([
    [409, { error: 'SESSION_SCRIPT_CHANGED' }, /This plan was saved after you opened it, so it was not changed/],
    [409, { error: 'SESSION_SCRIPT_SUPERSEDED' }, /replaced by a newer version, so it was not changed/],
    [403, { error: 'Forbidden: role not allowed' }, /Your account may not retire session plans, so the plan was not changed/],
    [400, { error: 'retired' }, /The server refused, so the plan was not changed/],
  ])('a refusal (%i %j) says the plan was not changed, in a plain sentence, and leaves it open', async (status, body, sentence) => {
    retireFetch(() => refusal(status, body));
    await openPlan();

    confirmRetire();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(sentence);
    // An ordinary message: --locked is the medical stop and nothing else.
    expect(alert.className).not.toMatch(/locked/);
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retire this plan' })).not.toBeDisabled());
  });

  it('no answer, a server fault or a rate limit is "not known": never "was not changed"', async () => {
    const handlers = [
      () => { throw new Error('offline'); },
      () => refusal(500, { error: 'boom' }),
      () => refusal(429, { error: 'Too many requests' }),
    ];
    for (const handler of handlers) {
      retireFetch(handler);
      const view = render(<CoachSessionScriptsPage />);
      fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
      await screen.findByText('Arrival and wraps');

      confirmRetire();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(/it is not known whether the plan was changed/);
      expect(alert).not.toHaveTextContent(/was not changed/);
      view.unmount();
    }
  });

  it('a double tap retires once, and no other plan can be opened or session started until it answers', async () => {
    let finish: ((value: Response) => void) | null = null;
    const { patches } = retireFetch(() => new Promise<Response>((resolve) => { finish = resolve; }));
    await openPlan();
    const plain = screen.getByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(plain).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Retire this plan' }));
    const retire = screen.getByRole('button', { name: 'Yes, retire it' });

    await act(async () => {
      fireEvent.click(retire);
      fireEvent.click(retire);
    });

    expect(patches).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Showing plan' })).toBeDisabled();
    expect(plain).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show retired plans' })).toBeDisabled();
    // Nor on this plan: a session must not go live on a plan while it is being retired,
    // and an editor opened now would be taken away with whatever was typed.
    expect(screen.getByRole('button', { name: 'Start live delivery' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit minutes and titles' })).toBeDisabled();

    await act(async () => {
      finish?.(jsonResponse({ outcome: 'retired', script: stored({ authoring_state: 'retired' }) }));
    });
    expect(await screen.findByText(/Friday sparring is retired\. It is kept,/)).toBeInTheDocument();
    await waitFor(() => expect(plain).not.toBeDisabled());
  });

  it('an empty list says "none yet" only when retired plans are being shown too', async () => {
    const urls: string[] = [];
    mockFetch((url) => {
      urls.push(url);
      if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse({ run: null });
      return jsonResponse({ scripts: [] });
    });
    render(<CoachSessionScriptsPage />);

    // Every plan may be retired: the list is empty, which is not the same as there being none.
    expect(await screen.findByText('No session plans in the list.')).toBeInTheDocument();
    expect(screen.getByText('Retired plans are kept and are not shown here. Show retired plans lists them.')).toBeInTheDocument();
    expect(screen.queryByText('No session plans yet.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show retired plans' }));

    expect(await screen.findByText('No session plans yet.')).toBeInTheDocument();
    expect(screen.queryByText(/Retired plans are kept and are not shown here/)).toBeNull();
    expect(urls).toContain('/api/pilot/session-scripts?include_retired=true');
  });

  it('retired, then shown, opened and brought back: the "is retired" notice does not outlive the plan coming back', async () => {
    let state = 'coach_reviewed';
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') {
        state = (JSON.parse(String(init.body)) as { retired: boolean }).retired ? 'retired' : 'coach_reviewed';
        return jsonResponse({ outcome: state === 'retired' ? 'retired' : 'brought_back', script: stored({ authoring_state: state }) });
      }
      if (url.includes('script_id=')) return jsonResponse({ script: stored({ authoring_state: state }) });
      // Retired plans are listed only when asked for.
      const shown = state !== 'retired' || url.includes('include_retired=true');
      return jsonResponse({ scripts: shown ? [{ ...FRIDAY, authoring_state: state }] : [] });
    });
    await openPlan();

    confirmRetire();
    expect(await screen.findByRole('status')).toHaveTextContent('Friday sparring is retired. It is kept, and is left out of the list unless retired plans are shown.');
    expect(await screen.findByText('No session plans in the list.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show retired plans' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
    await screen.findByRole('button', { name: 'Bring this plan back' });
    // Opening the plan takes the notice about it down: the plan now says its own state.
    expect(screen.queryByRole('status')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Bring this plan back' }));

    const notices = await screen.findAllByRole('status');
    expect(notices.map((notice) => notice.textContent)).toEqual(['This plan is back in the list.']);
    expect(screen.queryByText(/is retired/)).toBeNull();
  });

  it('opening a plan drops the refusal of the last one', async () => {
    retireFetch(() => refusal(409, { error: 'SESSION_SCRIPT_CHANGED' }));
    await openPlan();
    confirmRetire();
    await screen.findByRole('alert');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Showing plan' })).not.toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: 'Showing plan' }));

    await screen.findByText('Arrival and wraps');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// The medical-stop colour (--locked) means a medical stop and nothing else
// (AGENT_KERNEL.md, OD-2026-09-29-001). Nothing on this page is one.
describe('ordinary errors on this page', () => {
  it('a failed load, a failed live-run check and a failed start are plain boxed alerts, not the medical-stop colour', async () => {
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        if (init?.method === 'POST') return jsonResponse({ error: 'boom' }, false);
        return jsonResponse({ run: null });
      }
      return jsonResponse({ error: 'boom' }, false);
    });
    render(<CoachSessionScriptsPage />);

    const loadError = await screen.findByText('The session plans could not be loaded.');
    expect(loadError.className).not.toMatch(/locked/);
    expect(loadError.parentElement?.className).toMatch(/border-\[color:var\(--brass-300\)\]/);

    const start = screen.getByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    const startError = await screen.findByRole('alert');
    expect(startError.className).toMatch(/border-\[color:var\(--brass-300\)\]/);
    expect(startError.className).not.toMatch(/locked/);
  });

  it('no part of the page or its editor names the medical-stop token', () => {
    // A source check on purpose: it covers the alerts no case here renders.
    const fs = jest.requireActual('node:fs') as typeof import('node:fs');
    const path = jest.requireActual('node:path') as typeof import('node:path');
    for (const file of ['page.tsx', 'SessionScriptEditor.tsx']) {
      expect(fs.readFileSync(path.join(__dirname, file), 'utf8')).not.toMatch(/var\(--locked/);
    }
  });
});

// ---------------------------------------------------------------------------
// MARKING A PLAN REVIEWED (F-092). A plan made from a template starts as a
// draft; a coach marks it reviewed. Draft only: nothing un-marks a review.
// ---------------------------------------------------------------------------
describe('marking a plan reviewed', () => {
  const READ_AT = '2026-10-13T15:00:00.000Z';
  const stored = (overrides: Record<string, unknown> = {}) => detail({ version: 1, updated_at: READ_AT, ...overrides });

  /** The list and the open plan both read `state`; a successful PATCH moves it on. */
  function reviewFetch(initial: string, answer?: (body: Record<string, unknown>) => Response) {
    let state = initial;
    const patches: Array<Record<string, unknown>> = [];
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patches.push(body);
        if (answer) return answer(body);
        state = 'coach_reviewed';
        return jsonResponse({ outcome: 'reviewed', script: stored({ authoring_state: state, updated_at: '2026-10-13T16:00:00.000Z' }) });
      }
      return url.includes('script_id=')
        ? jsonResponse({ script: stored({ authoring_state: state }) })
        : jsonResponse({ scripts: [{ ...FRIDAY, authoring_state: state }] });
    });
    return { patches };
  }

  async function openPlan() {
    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
    await screen.findByText('Arrival and wraps');
  }

  it('a draft offers Mark reviewed; pressed, the list reads "Coach reviewed" and the button goes', async () => {
    const { patches } = reviewFetch('draft');
    await openPlan();
    expect(screen.getByText('Draft')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Friday sparring is marked coach reviewed.');
    expect(patches).toEqual([{ script_id: 'scr-friday', expected_updated_at: READ_AT, reviewed: true }]);
    expect(await screen.findByText('Coach reviewed')).toBeInTheDocument();
    expect(screen.queryByText('Draft')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
    // Still open, and the other controls are as they were.
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retire this plan' })).toBeInTheDocument();
  });

  it.each(['coach_reviewed', 'in_use', 'retired'])('a plan that is %s offers no Mark reviewed', async (state) => {
    reviewFetch(state);
    await openPlan();
    expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
  });

  it.each([
    [409, { error: 'SESSION_SCRIPT_RETIRED' }, /This plan is retired, so it was not marked reviewed\. Bring it back first\./],
    [409, { error: 'SESSION_SCRIPT_CHANGED' }, /This plan was saved after you opened it, so it was not changed/],
    [403, { error: 'Forbidden: role not allowed' }, /Your account may not mark session plans reviewed, so the plan was not changed/],
  ])('a refusal (%i %j) says so in a plain sentence and leaves the plan open as a draft', async (status, body, sentence) => {
    reviewFetch('draft', () => ({ ok: false, status, json: async () => body }) as Response);
    await openPlan();

    fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
    expect(screen.getByText('Arrival and wraps')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark reviewed' })).not.toBeDisabled());
  });
});

// AUDIT 2026-10-17 ITEM 8. The plan's other formats were listed by name and
// could not be read. Each now opens on the page and says whether an edit to
// the blocks reaches it (Overwatch Q8 "A").
describe("a plan's other formats", () => {
  it('each format opens to its text, and says whether edits to the blocks change it', async () => {
    mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail({ renderings: [
        { rendering_id: 'ren-1', format: 'cheat_sheet', audience_note: 'Coach, in hand', body: 'Friday sparring\n\n0-10 min  Arrival', generated_from_blocks: true },
        { rendering_id: 'ren-2', format: 'instructor_script', audience_note: '', body: 'Say this first.', generated_from_blocks: false },
        { rendering_id: 'ren-3', format: 'parent_summary', audience_note: 'Families', body: 'Tonight we worked on defence.', generated_from_blocks: true },
      ] }) })
      : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    const formats = await screen.findByRole('region', { name: 'Other formats of this plan' });
    const [sheet, script, parent] = within(formats).getAllByRole('group');
    expect(within(sheet).getByText('Cheat sheet')).toBeInTheDocument();
    expect(within(sheet).getByText('Made from the blocks.')).toBeInTheDocument();
    expect(within(sheet).getByText('Coach, in hand')).toBeInTheDocument();
    // The text as written, line breaks and spacing kept.
    expect(within(sheet).getByText('Friday sparring' + String.fromCharCode(10, 10) + '0-10 min  Arrival', { normalizer: (text) => text })).toHaveClass('whitespace-pre-wrap');
    expect(within(script).getByText('Instructor script')).toBeInTheDocument();
    expect(within(script).getByText('Written by hand. Edits to the blocks do not change it.')).toBeInTheDocument();
    expect(within(script).getByText('Say this first.')).toBeInTheDocument();
    expect(within(script).queryByText('For:')).not.toBeInTheDocument();
    // A family format made from the blocks is not re-rendered by an edit, and says so.
    expect(within(parent).getByText('Made from the blocks when it was written. Edits to the blocks do not change it.')).toBeInTheDocument();
    expect(within(parent).getByText('Tonight we worked on defence.')).toBeInTheDocument();
    expect(screen.queryByText(/Also authored for/)).not.toBeInTheDocument();
  });

  it('a plan with no other formats shows no formats section', async () => {
    mockFetch((url) => (url.includes('script_id')
      ? jsonResponse({ script: detail({ renderings: [] }) })
      : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('0-10 min')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Other formats of this plan' })).not.toBeInTheDocument();
  });
});

// D4 (OD-2026-10-21-002): the start says which class the session is for.
describe('the class a new session is for', () => {
  const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const YOUTH = { class_id: 'class-youth', title: 'Youth boxing', start_at: soon(-10), end_at: soon(50), held_by_other_session: false };
  const ADULT = { class_id: 'class-adult', title: 'Adult boxing', start_at: soon(-5), end_at: soon(55), held_by_other_session: false };

  function withClasses(classes: unknown[], runsPost: (body: Record<string, unknown>) => Response) {
    const posts: Array<Record<string, unknown>> = [];
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        return runsPost(body);
      }
      if (url.includes('classes=today')) return jsonResponse({ classes });
      if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse(url.includes('script_id=') ? { runs: [] } : { run: null });
      return url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [] });
    });
    return posts;
  }

  it('opens on the one class under way and starts the session tied to it', async () => {
    const posts = withClasses([YOUTH], () => jsonResponse({ run: liveRunRow({ script_id: null, script_version: null, current_block_id: null, class_id: 'class-youth' }) }));
    render(<CoachSessionScriptsPage />);
    expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
    const start = screen.getByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
    expect(posts).toEqual([{ class_id: 'class-youth' }]);
  });

  it('with two classes under way, nothing starts until the coach chooses', async () => {
    const posts = withClasses([YOUTH, ADULT], () => jsonResponse({ run: liveRunRow({ script_id: null, script_version: null, current_block_id: null }) }));
    render(<CoachSessionScriptsPage />);
    expect(await screen.findByText('Choose the class, or No class, to start.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a plain session' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'No class (open gym)' }));
    const start = screen.getByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/coach/class'));
    expect(posts).toEqual([{}]);
  });

  it('a default that has gone stale is never started: the class is shown again first', async () => {
    const posts = withClasses([{ ...YOUTH, end_at: soon(1) }], () => jsonResponse({ run: liveRunRow({ script_id: null, script_version: null, current_block_id: null }) }));
    render(<CoachSessionScriptsPage />);
    expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
    // The page sat open: the class ended before Start was pressed.
    const later = Date.now() + 5 * 60_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Start a plain session' }));
      expect((await screen.findByRole('alert')).textContent).toContain('The class under way has changed');
      expect(posts).toEqual([]);
      // No class is under way any more: the coach now chooses, and Start waits for it.
      expect(screen.getByRole('radio', { name: /Youth boxing/ })).not.toBeChecked();
      expect(screen.getByText('Choose the class, or No class, to start.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start a plain session' })).toBeDisabled();
    } finally {
      clock.mockRestore();
    }
  });

  it('shows the server\'s words when the class cannot be tied', async () => {
    withClasses([YOUTH], () => jsonResponse({ error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' }, false));
    render(<CoachSessionScriptsPage />);
    expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
    const start = screen.getByRole('button', { name: 'Start a plain session' });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    expect((await screen.findByRole('alert')).textContent).toBe('Another live session is already running this class.');
  });
});

// OW27-29 A, "Class keeps the plan; Start runs it" (docs/current/OWNER_DECISIONS.md:1514-1523): the
// opened plan offers "Schedule a class", which opens /schedule with this plan named (lane W4-5, SP-4b).
describe('Schedule a class from the opened plan', () => {
  // An id that needs encoding: a space, a slash and an ampersand.
  const ODD_ID = 'scr friday/2&x';

  function planFetch(opened: Record<string, unknown>, handlers: Parameters<typeof routedFetch>[0] = {}) {
    return routedFetch({
      scripts: (url) => (url.includes('script_id') ? jsonResponse({ script: detail(opened) }) : jsonResponse({ scripts: [FRIDAY] })),
      ...handlers,
    });
  }

  async function openPlan() {
    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open plan' }));
    await screen.findByRole('heading', { name: 'Friday sparring' });
  }

  it('opens /schedule with the plan named, its id encoded', async () => {
    planFetch({ script_id: ODD_ID });
    await openPlan();

    fireEvent.click(await screen.findByRole('button', { name: 'Schedule a class' }));

    expect(mockRouter.push).toHaveBeenCalledWith('/schedule?plan=scr%20friday%2F2%26x');
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });

  it('is offered for a plan with no blocks: a class can be planned ahead', async () => {
    planFetch({ blocks: [] });
    await openPlan();

    expect(await screen.findByText(/cannot be delivered live until it has blocks/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Schedule a class' }));
    expect(mockRouter.push).toHaveBeenCalledWith('/schedule?plan=scr-friday');
  });

  it('is not offered on a retired plan', async () => {
    planFetch({ authoring_state: 'retired' });
    await openPlan();

    expect(await screen.findByRole('button', { name: 'Bring this plan back' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a class' })).toBeNull();
  });

  it('is not offered while the plan is being edited, and comes back on Cancel', async () => {
    planFetch({});
    await openPlan();
    expect(await screen.findByRole('button', { name: 'Schedule a class' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit minutes and titles' }));
    await screen.findByRole('form', { name: 'Edit plan' });
    expect(screen.queryByRole('button', { name: 'Schedule a class' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Schedule a class' })).toBeInTheDocument();
  });

  it('is disabled while a start is in progress, like the buttons beside it', async () => {
    planFetch({}, { runsPost: () => new Promise<Response>(() => {}) as unknown as Response });
    await openPlan();
    const start = screen.getByRole('button', { name: 'Start live delivery' });
    await waitFor(() => expect(start).not.toBeDisabled());
    expect(screen.getByRole('button', { name: 'Schedule a class' })).not.toBeDisabled();

    fireEvent.click(start);

    expect(await screen.findByRole('button', { name: 'Starting...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Schedule a class' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit minutes and titles' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Schedule a class' }));
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('is disabled while a save is in progress (a retire), and goes with the plan once it is retired', async () => {
    let finish: ((value: Response) => void) | null = null;
    mockFetch((url, init) => {
      if (url.includes('/api/pilot/session-scripts/runs')) {
        return url.includes('script_id=') ? jsonResponse({ runs: [] }) : jsonResponse({ run: null });
      }
      if (init?.method === 'PATCH') return new Promise<Response>((resolve) => { finish = resolve; }) as unknown as Response;
      return url.includes('script_id') ? jsonResponse({ script: detail() }) : jsonResponse({ scripts: [FRIDAY] });
    });
    await openPlan();
    expect(screen.getByRole('button', { name: 'Schedule a class' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Retire this plan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, retire it' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Schedule a class' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Edit minutes and titles' })).toBeDisabled();

    await act(async () => {
      finish?.(jsonResponse({ outcome: 'retired', script: detail({ authoring_state: 'retired' }) }));
    });
    // Retired: the plan is closed, so the button goes with it.
    expect(await screen.findByText(/Friday sparring is retired\. It is kept,/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a class' })).toBeNull();
  });
});

// LIVEMIN-1 PR b: a step with no set minutes never shows its placeholder minutes on the plan page.
describe('a plan with a step that has no set minutes (LIVEMIN-1)', () => {
  it('shows "You set the time" on the sparring step, "No set time" on a quiet one, and every other step\'s own length', async () => {
    const [arrival, drill] = detail().blocks;
    const unset = detail({
      blocks: [
        { ...arrival, minutes_set: true },
        { ...drill, block_id: 'blk-s', block_order: 2, block_label: 'Sparring', minutes_set: false, contact_level: 'controlled_sparring' },
        { ...drill, block_id: 'blk-i', block_order: 3, block_label: 'Inside work', minutes_set: false, contact_level: 'none' },
        { ...drill, block_id: 'blk-b', block_order: 4, block_label: 'Bag work', start_offset_min: 25, end_offset_min: 33, minutes_set: true },
      ],
    });
    mockFetch((url) => (url.includes('script_id') ? jsonResponse({ script: unset }) : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    const list = await screen.findByRole('list', { name: 'Session blocks, in the order they run' });
    const plaques = within(list).getAllByRole('listitem').map((item) => item.querySelector('.plaque')?.textContent);
    expect(plaques).toEqual(['10 min', 'You set the time', 'No set time', '8 min']);
    expect(within(list).queryByText(/\d+-\d+ min/)).toBeNull();
  });

  it('a plan whose steps are all set shows the minute ranges as before', async () => {
    const set = detail({ blocks: detail().blocks.map((stored) => ({ ...stored, minutes_set: true })) });
    mockFetch((url) => (url.includes('script_id') ? jsonResponse({ script: set }) : jsonResponse({ scripts: [FRIDAY] })));

    render(<CoachSessionScriptsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /open plan/i }));

    expect(await screen.findByText('0-10 min')).toBeInTheDocument();
    expect(screen.getByText('10-25 min')).toBeInTheDocument();
  });
});
