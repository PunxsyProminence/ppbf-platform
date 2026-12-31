/**
 * @jest-environment jsdom
 */

/*
 * The coach UI over athlete development blocks.
 *
 * Two properties are worth a test here and the rest is the route's job:
 *
 *   1. the page never invents training science. No score, no percentage, no
 *      progress bar, no periodization label, and no status that advanced
 *      because a date passed. The order this slice serves names each of those
 *      explicitly, and the way to keep them out of a UI is to assert their
 *      absence rather than to remember.
 *   2. a failed read is never rendered as "this athlete has no plan". A coach
 *      who reads that writes a second block over a first one they could not
 *      see.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';

import { DEVELOPMENT_PLANS_PAGE, PASSBOOK_PAGE } from '@/components/athleteRecordPages';
import { handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import CoachDevelopmentBlocksPage from './page';

/* The ten domains, mirrored ONLY as stub data. The page holds no copy of the
   vocabulary -- it renders what the route serves -- so this list exists to
   make the stub realistic, not to pin anything. The real pin (that every
   served domain has a human label) lives in the route's own test, which runs
   under node and can import both the module and the page; importing the
   server module here pulls in `pg` and jsdom has no TextEncoder for it. */
const SERVED_DOMAINS = [
  'technical', 'physical', 'conditioning', 'mental', 'recovery_load',
  'sparring_live_progression', 'competition_preparation', 'tactical_film_study',
  'lifestyle_athlete_identity', 'nutrition_body_composition',
];

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Rosa Delgado' },
  { athlete_id: 'ath-2', full_name: 'Marcus Webb' },
];

function blockRow(overrides: Record<string, unknown> = {}) {
  return {
    block_id: 'blk-1',
    athlete_id: 'ath-1',
    title: 'Winter technical block',
    training_emphasis: 'Guard recovery off the jab.',
    starts_on: '2026-09-01',
    ends_on: '2026-10-13',
    status: 'draft',
    target_competition_id: null,
    target_wrestling_event_id: null,
    target: null,
    created_by_account_id: 'acct-coach-a',
    created_by_name: 'Coach Rivera',
    created_at: '2026-08-28T00:00:00.000Z',
    updated_at: '2026-08-28T00:00:00.000Z',
    ...overrides,
  };
}

function objectiveRow(overrides: Record<string, unknown> = {}) {
  return {
    objective_id: 'obj-1',
    block_id: 'blk-1',
    domain: 'technical',
    objective: 'Jab off the back foot under pressure, not just off the front.',
    status: 'draft',
    created_by_account_id: 'acct-coach-a',
    created_at: '2026-08-28T00:00:00.000Z',
    updated_at: '2026-08-28T00:00:00.000Z',
    ...overrides,
  };
}

const TEMPLATES = [
  {
    id: 'power',
    name: 'Power',
    title: 'Power block',
    emphasis: 'Turn strength into speed. [AI-H] AI rule of thumb. - 3-6 sets of 1-5 reps at about 30-60% 1RM.',
    evidence: [{ tag: 'PS', text: 'A boxing strike contraction can happen in under 300 ms.' }],
  },
];

interface Stubs {
  templatesAdult?: boolean;
  rosterOk?: boolean;
  roster?: typeof ROSTER;
  blocksOk?: boolean;
  blocks?: Array<Record<string, unknown>>;
  writeOk?: boolean;
  writeError?: string;
  targetOptionsOk?: boolean;
  targetOptions?: Array<Record<string, unknown>>;
  domainsOk?: boolean;
  domains?: string[];
  objectivesOk?: boolean;
  objectives?: Array<Record<string, unknown>>;
  objectiveWriteOk?: boolean;
  objectiveWriteError?: string;
  runOptionsOk?: boolean;
  runOptions?: Array<Record<string, unknown>>;
  // RUNS-1 (26C-F6): answers the picker read by its URL, for paging and the day filter; 'fail' is
  // a failed read.
  runOptionsByUrl?: (url: string) => { runs: Array<Record<string, unknown>>; has_more?: boolean } | 'fail';
  linkedSessionsOk?: boolean;
  linkedSessions?: Array<Record<string, unknown>>;
  linkOk?: boolean;
  linkError?: string;
  linkCreated?: boolean;
  /* objectivesOk / objectives / objectiveWriteOk / objectiveWriteError are
     declared once above -- both lanes added the same four and the merge kept
     both sets with no conflict marker. objectiveLinks is the only field
     unique to this set, so it is the only one that survives here. */
  objectiveLinks?: Array<Record<string, unknown>>;
  reviewReadOk?: boolean;
  reviews?: Array<Record<string, unknown>>;
  evidence?: Array<Record<string, unknown>>;
  reviewWriteOk?: boolean;
  reviewWriteError?: string;
  /* The session-objective-links GET, failed INDEPENDENTLY of the
     development-block-objectives GET. Two different routes feed two different
     loaders that share one data map, and `objectivesOk` drove both -- so no
     test could put one loader's failure beside the other's success, which is
     the only arrangement in which the bug below is visible. */
  sessionObjectivesOk?: boolean;
  /** Delays the write response, so a second click lands while the first is in
      flight. Without this a double-submit test proves nothing. */
  holdWrite?: () => Promise<void>;
  /** GET /api/pilot/progression/gaps (ROUTE-1's RC-3 input). */
  gapsOk?: boolean;
  gaps?: Array<Record<string, unknown>>;
  /** GET and POST /api/pilot/coach/session-objective-outcomes (OUTCOME-1c). */
  outcomesOk?: boolean;
  outcomes?: Array<Record<string, unknown>>;
  outcomeWriteOk?: boolean;
  outcomeWriteError?: string;
  holdOutcomeWrite?: () => Promise<void>;
  /** 21B-F3: a write that reaches the server but whose reply never arrives. */
  loseReply?: boolean;
  /** Whose session it is, for the one press that asks; left out, that cannot be read. */
  signedInAs?: string;
  /** Runs when a write reaches the server, to change what a later read returns. */
  onWrite?: () => void;
  /** Every read of blocks, objectives, sessions and reviews fails once a write has been seen. */
  readsFailAfterWrite?: boolean;
}

function outcomeRow(overrides: Record<string, unknown> = {}) {
  return {
    outcome_id: 'out-1',
    run_id: 'run-1',
    objective_id: 'obj-a',
    block_id: 'blk-1',
    outcome: 'partly_met',
    note: 'Held the centre for two rounds of three.',
    recorded_by_name: 'Coach Rivera',
    recorded_at: '2026-09-08T21:00:00.000Z',
    script_name: 'Tuesday Technical',
    delivered_on: '2026-09-08',
    ...overrides,
  };
}

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    run_id: 'run-1',
    script_id: 'scr-1',
    script_name: 'Tuesday Technical',
    delivered_on: '2026-09-08',
    delivered_by_account_id: 'acct-coach-a',
    run_state: 'completed',
    athletes_present: 9,
    blocks_completed: 4,
    deviation_note: '',
    what_worked: '',
    what_did_not: '',
    linked_by_account_id: 'acct-coach-a',
    linked_at: '2026-09-08T20:00:00.000Z',
    ...overrides,
  };
}


function evidenceRow(overrides: Record<string, unknown> = {}) {
  return {
    key: 'training_attempts',
    label: 'Training attempts recorded',
    recorded: 0,
    openInWindow: 0,
    recent: [],
    ...overrides,
  };
}

function reviewRow(overrides: Record<string, unknown> = {}) {
  return {
    review_id: 'rev-1',
    block_id: 'blk-1',
    adherence_state: 'under_delivered',
    deviations: '',
    reason: '',
    what_worked: '',
    what_did_not: '',
    next_adjustment: '',
    reviewed_by_account_id: 'acct-coach-a',
    created_at: '2026-10-14T00:00:00.000Z',
    ...overrides,
  };
}

function runOptionRow(overrides: Record<string, unknown> = {}) {
  return {
    run_id: 'run-1',
    script_id: 'scr-1',
    script_name: 'Tuesday Technical',
    delivered_on: '2026-09-08',
    run_state: 'completed',
    ...overrides,
  };
}

const writes: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
let writeSeen = false;

function installFetch(stubs: Stubs = {}): jest.Mock {
  writes.length = 0;
  writeSeen = false;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/coach/athletes')) {
      return {
        ok: stubs.rosterOk ?? true,
        status: stubs.rosterOk === false ? 503 : 200,
        json: async () => ({ ok: true, items: stubs.roster ?? ROSTER }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/development-block-templates')) {
      const optIn = url.includes('minor_opt_in=1');
      const adult = stubs.templatesAdult ?? true;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          athlete_is_adult: adult,
          templates: adult || optIn ? TEMPLATES : [],
          withheld_reason: adult || optIn ? null : 'minor_or_no_date_of_birth',
        }),
      } as Response;
    }
    /* Matched BEFORE the blocks branch. The two paths are distinct --
       'development-block-objectives' does not contain 'development-blocks' --
       but ordering them this way keeps the file honest if either name ever
       moves. */
    if (url.includes('/api/pilot/coach/development-block-objectives')) {
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url.includes('domains=options')) {
        return {
          ok: stubs.domainsOk ?? true,
          status: stubs.domainsOk === false ? 503 : 200,
          json: async () => ({ ok: true, domains: stubs.domains ?? SERVED_DOMAINS }),
        } as Response;
      }
      if (method === 'GET') {
        return {
          ok: (stubs.objectivesOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen),
          status: (stubs.objectivesOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen) ? 200 : 503,
          json: async () => ({ ok: true, objectives: stubs.objectives ?? [] }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.loseReply) throw new TypeError('network lost');
      return {
        ok: stubs.objectiveWriteOk ?? true,
        status: stubs.objectiveWriteOk === false ? 400 : 200,
        json: async () => (stubs.objectiveWriteOk === false
          ? { error: stubs.objectiveWriteError ?? 'refused' }
          : { ok: true, objective: objectiveRow() }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/development-blocks')) {
      const method = init?.method ?? 'GET';
      // The picker branch, matched before the block reads: both live on the
      // same path and are told apart by ?targets=options, exactly as the route
      // tells them apart.
      if (method === 'GET' && url.includes('targets=options')) {
        return {
          ok: stubs.targetOptionsOk ?? true,
          status: stubs.targetOptionsOk === false ? 503 : 200,
          json: async () => ({ ok: true, options: stubs.targetOptions ?? [] }),
        } as Response;
      }
      if (method === 'GET') {
        return {
          ok: (stubs.blocksOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen),
          status: (stubs.blocksOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen) ? 200 : 503,
          json: async () => ({ ok: true, blocks: stubs.blocks ?? [] }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.holdWrite) {
        await stubs.holdWrite();
      }
      if (stubs.loseReply) throw new TypeError('network lost');
      return {
        ok: stubs.writeOk ?? true,
        status: stubs.writeOk === false ? 400 : 200,
        json: async () => (stubs.writeOk === false
          ? { error: stubs.writeError ?? 'refused' }
          : { ok: true, block: blockRow() }),
      } as Response;
    }
    if (url.includes('/api/pilot/auth/session')) {
      if (init?.method !== 'POST') return { ok: false, status: 405, json: async () => ({}) } as Response;
      if (stubs.signedInAs === undefined) throw new TypeError('network lost');
      return { ok: true, status: 200, json: async () => ({ authenticated: true, account_id: stubs.signedInAs }) } as Response;
    }
    if (url.includes('/api/pilot/coach/block-review')) {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        return {
          ok: (stubs.reviewReadOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen),
          status: (stubs.reviewReadOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen) ? 200 : 503,
          json: async () => ({
            ok: true,
            reviews: stubs.reviews ?? [],
            evidence: stubs.evidence ?? [],
          }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.loseReply) throw new TypeError('network lost');
      return {
        ok: stubs.reviewWriteOk ?? true,
        status: stubs.reviewWriteOk === false ? 400 : 201,
        json: async () => (stubs.reviewWriteOk === false
          ? { error: stubs.reviewWriteError ?? 'refused' }
          : { ok: true, review: reviewRow() }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/session-objective-links')) {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        const ok = stubs.sessionObjectivesOk ?? stubs.objectivesOk ?? true;
        return {
          ok,
          status: ok ? 200 : 503,
          json: async () => ({
            ok: true,
            objectives: stubs.objectives ?? [],
            links: stubs.objectiveLinks ?? [],
          }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.loseReply) throw new TypeError('network lost');
      return {
        ok: stubs.objectiveWriteOk ?? true,
        status: stubs.objectiveWriteOk === false ? 400 : 200,
        json: async () => (stubs.objectiveWriteOk === false
          ? { error: stubs.objectiveWriteError ?? 'refused' }
          : { ok: true, created: true }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/session-block-links')) {
      const method = init?.method ?? 'GET';
      // The picker branch, matched before the per-block read exactly as the
      // route tells them apart.
      if (method === 'GET' && url.includes('runs=options')) {
        if (stubs.runOptionsByUrl) {
          const answer = stubs.runOptionsByUrl(url);
          if (answer === 'fail') return { ok: false, status: 503, json: async () => ({ ok: false }) } as Response;
          return { ok: true, status: 200, json: async () => ({ ok: true, ...answer }) } as Response;
        }
        return {
          ok: stubs.runOptionsOk ?? true,
          status: stubs.runOptionsOk === false ? 503 : 200,
          json: async () => ({ ok: true, runs: stubs.runOptions ?? [runOptionRow()] }),
        } as Response;
      }
      if (method === 'GET') {
        return {
          ok: (stubs.linkedSessionsOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen),
          status: (stubs.linkedSessionsOk ?? true) && !(stubs.readsFailAfterWrite && writeSeen) ? 200 : 503,
          json: async () => ({ ok: true, sessions: stubs.linkedSessions ?? [] }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.loseReply) throw new TypeError('network lost');
      if (stubs.holdWrite) {
        await stubs.holdWrite();
      }
      return {
        ok: stubs.linkOk ?? true,
        status: stubs.linkOk === false ? 400 : 200,
        json: async () => (stubs.linkOk === false
          ? { error: stubs.linkError ?? 'refused' }
          : { ok: true, created: stubs.linkCreated ?? true }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/session-objective-outcomes')) {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        return {
          ok: stubs.outcomesOk ?? true,
          status: stubs.outcomesOk === false ? 503 : 200,
          json: async () => ({ ok: true, outcomes: stubs.outcomes ?? [] }),
        } as Response;
      }
      writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      writeSeen = true;
      stubs.onWrite?.();
      if (stubs.loseReply) throw new TypeError('network lost');
      if (stubs.holdOutcomeWrite) {
        await stubs.holdOutcomeWrite();
      }
      return {
        ok: stubs.outcomeWriteOk ?? true,
        status: stubs.outcomeWriteOk === false ? 404 : 201,
        json: async () => (stubs.outcomeWriteOk === false
          ? { ok: false, error: stubs.outcomeWriteError ?? 'refused' }
          : { ok: true, outcome: outcomeRow() }),
      } as Response;
    }
    if (url.includes('/api/pilot/progression/gaps')) {
      if ((init?.method ?? 'GET') !== 'GET') throw new Error(`Unexpected gap write: ${url}`);
      return {
        ok: stubs.gapsOk ?? true,
        status: stubs.gapsOk === false ? 503 : 200,
        json: async () => ({ items: stubs.gaps ?? [] }),
      } as Response;
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderPage(stubs: Stubs = {}) {
  const fetchMock = installFetch(stubs);
  await act(async () => {
    render(<CoachDevelopmentBlocksPage />);
  });
  return fetchMock;
}

async function pickAthlete(id: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: id } });
  });
}

/* The sessions and plan-vs-actual panels load when a coach opens them, the
   same way the objectives panel does -- a dozen blocks must not mean a dozen
   extra reads. Tests that assert on their contents open them first, which is
   also what a coach does. */
async function openSessions() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
  });
}

async function openReview() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Plan vs actual' }));
  });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('choosing an athlete', () => {
  test('the picker offers exactly the athletes the access route returned', async () => {
    await renderPage();

    const picker = screen.getByLabelText('Which athlete') as HTMLSelectElement;
    expect(Array.from(picker.options).map((option) => option.value).filter(Boolean))
      .toEqual(['ath-1', 'ath-2']);
  });

  test('the roster comes from the access contract, not the whole-gym roster read', async () => {
    const fetchMock = await renderPage();

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/api/pilot/coach/athletes'))).toBe(true);
    expect(urls.some((url) => url.includes('/api/pilot/athletes/list'))).toBe(false);
  });

  test('a failed roster read is not rendered as "you have no athletes"', async () => {
    await renderPage({ rosterOk: false });

    expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.queryByText(/no active athletes in your gym/i)).toBeNull();
  });

  test('a coach with genuinely none is told that, distinctly', async () => {
    await renderPage({ roster: [] });

    expect(screen.getByText(/no active athletes in your gym/i)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/i)).toBeNull();
  });
});

// Lane AS-11 (app scrub CF-15; Q2 = A): Passbook's line opens this page on
// the athlete, taken from page memory and chosen only when the access
// contract's roster lists them. No athlete id is read from the address.
describe('arriving from a link (lane AS-11)', () => {
  const blockReads = (fetchMock: jest.Mock) => fetchMock.mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes('/api/pilot/coach/development-blocks?athlete_id='));
  const picked = () => (screen.getByLabelText('Which athlete') as HTMLSelectElement).value;

  afterEach(() => {
    takeArrivalAthlete(DEVELOPMENT_PLANS_PAGE);
    takeArrivalAthlete(PASSBOOK_PAGE);
    window.history.replaceState(null, '', '/');
  });

  test('a hand-off opens the rostered athlete it names and reads their blocks', async () => {
    handOffArrivalAthlete('ath-2', DEVELOPMENT_PLANS_PAGE);
    const fetchMock = await renderPage({ blocks: [blockRow({ athlete_id: 'ath-2' })] });
    await act(async () => {});

    expect(picked()).toBe('ath-2');
    expect(blockReads(fetchMock)).toEqual([expect.stringMatching(/athlete_id=ath-2$/)]);
    expect(screen.getByText('Winter technical block')).toBeTruthy();
  });

  test('a hand-off for an athlete the roster does not list chooses nobody and reads nothing', async () => {
    handOffArrivalAthlete('ath-9', DEVELOPMENT_PLANS_PAGE);
    const fetchMock = await renderPage();
    await act(async () => {});

    expect(picked()).toBe('');
    expect(blockReads(fetchMock)).toEqual([]);
  });

  test('a hand-off with a roster that fails to load chooses nobody and reads nothing', async () => {
    handOffArrivalAthlete('ath-2', DEVELOPMENT_PLANS_PAGE);
    const fetchMock = await renderPage({ rosterOk: false });
    await act(async () => {});

    expect(picked()).toBe('');
    expect(blockReads(fetchMock)).toEqual([]);
  });

  test('a hand-off meant for another page is not taken here', async () => {
    handOffArrivalAthlete('ath-2', PASSBOOK_PAGE);
    const fetchMock = await renderPage();
    await act(async () => {});

    expect(picked()).toBe('');
    expect(blockReads(fetchMock)).toEqual([]);
  });

  test('an athlete id in the address opens nothing', async () => {
    window.history.replaceState(null, '', '/coach/development-blocks?athlete_id=ath-2');
    const fetchMock = await renderPage();
    await act(async () => {});

    expect(picked()).toBe('');
    expect(blockReads(fetchMock)).toEqual([]);
  });

  test('under StrictMode the hand-off opens the athlete, and their blocks are read once', async () => {
    handOffArrivalAthlete('ath-2', DEVELOPMENT_PLANS_PAGE);
    const fetchMock = installFetch({ blocks: [blockRow({ athlete_id: 'ath-2' })] });
    await act(async () => {
      render(<StrictMode><CoachDevelopmentBlocksPage /></StrictMode>);
    });
    await act(async () => {});

    expect(picked()).toBe('ath-2');
    expect(blockReads(fetchMock)).toHaveLength(1);
  });

  test('a hand-off is taken once: the next visit opens with nobody chosen', async () => {
    handOffArrivalAthlete('ath-2', DEVELOPMENT_PLANS_PAGE);
    await renderPage();
    await act(async () => {});
    document.body.innerHTML = '';
    const fetchMock = await renderPage();
    await act(async () => {});

    expect(picked()).toBe('');
    expect(blockReads(fetchMock)).toEqual([]);
  });
});

describe('reading blocks back', () => {
  test('a stored block is shown with the words the coach wrote', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    expect(screen.getByText('Winter technical block')).toBeTruthy();
    expect(screen.getByText('Guard recovery off the jab.')).toBeTruthy();
    // Matched as the badge, not as an <option> in either status picker --
    // 'Draft' is a word this page renders in three places.
    expect(document.body.querySelector('.badge.badge--filed')?.textContent).toBe('Draft');
  });

  test('the block is read scoped to the chosen athlete', async () => {
    const fetchMock = await renderPage({ blocks: [] });
    await pickAthlete('ath-2');

    const reads = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('development-blocks'));
    expect(reads.some((url) => url.includes('athlete_id=ath-2'))).toBe(true);
  });

  test('an athlete with no block is told so, plainly', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/No development plan has been written/i)).toBeTruthy();
  });

  test('a failed block read never reads as "no plan"', async () => {
    // The consequence is concrete: a coach who believes there is no plan
    // writes a second one over a first one they could not see.
    await renderPage({ blocksOk: false });
    await pickAthlete('ath-1');

    expect(screen.getByText(/could not be read/i)).toBeTruthy();
    expect(screen.queryByText(/No development plan has been written/i)).toBeNull();
  });

  test('the creator is shown, and the page offers no way to change it', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    /* Asserts a NAME now: this line used to render the raw
       created_by_account_id, which is the absence of attribution rather than
       attribution. The point of this case is unchanged -- the creator is
       shown, and no edit path can rewrite who wrote the plan. */
    expect(screen.getByText(/Written by Coach Rivera/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    expect(screen.queryByLabelText(/written by/i)).toBeNull();
    expect(screen.queryByLabelText(/created by/i)).toBeNull();
  });
});

describe('writing a block', () => {
  test('the chosen athlete is the subject, and the form sends what was typed', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Winter technical block' } });
    fireEvent.change(screen.getByLabelText('Training emphasis'), { target: { value: 'Guard recovery off the jab.' } });
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: '2026-10-13' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });

    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe('POST');
    expect(writes[0].body).toEqual({
      athlete_id: 'ath-1',
      title: 'Winter technical block',
      training_emphasis: 'Guard recovery off the jab.',
      starts_on: '2026-09-01',
      ends_on: '2026-10-13',
      status: 'draft',
    });
  });

  test('no organization id is ever sent', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });

    expect(Object.keys(writes[0].body)).not.toContain('organization_id');
    expect(Object.keys(writes[0].body)).not.toContain('created_by_account_id');
  });

  test('a double click writes exactly one block', async () => {
    /* The write is held open so the second click lands while the first is
       genuinely in flight -- which is the only moment a duplicate plan can be
       written. Clicking twice inside one act() flushes nothing in between and
       would pass against a component with no guard at all. */
    let release: (() => void) | undefined;
    await renderPage({ blocks: [], holdWrite: () => new Promise<void>((resolve) => { release = resolve; }) });
    await pickAthlete('ath-1');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });

    const save = screen.getByRole('button', { name: 'Save plan' });
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: /Saving/i }));

    expect(writes.filter((write) => write.method === 'POST')).toHaveLength(1);

    await act(async () => { release?.(); });
    expect(writes.filter((write) => write.method === 'POST')).toHaveLength(1);

    // The guard releases once the request settles, so a genuine second block
    // is still possible.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });
    expect(writes.filter((write) => write.method === 'POST')).toHaveLength(2);
  });

  test("the server's refusal is shown in the server's own words", async () => {
    await renderPage({
      blocks: [],
      writeOk: false,
      writeError: 'A development block cannot end before it begins.',
    });
    await pickAthlete('ath-1');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });

    expect(screen.getByText('A development block cannot end before it begins.')).toBeTruthy();
    expect(screen.queryByText('Block saved.')).toBeNull();
  });

  test('a refused write does not report a save', async () => {
    await renderPage({ blocks: [], writeOk: false });
    await pickAthlete('ath-1');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });

    expect(screen.queryByText('Block saved.')).toBeNull();
  });
});

describe('editing a block', () => {
  test('an edit sends the block id and the changed fields, never an athlete', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    // Both forms carry a "Title" label once the editor opens, so this asks for
    // the editor's own field by its per-block id rather than by the label.
    fireEvent.change(screen.getByLabelText('Title', { selector: '#edit-title-blk-1' }), {
      target: { value: 'Renamed block' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    const patch = writes.find((write) => write.method === 'PATCH');
    expect(patch?.body.block_id).toBe('blk-1');
    expect(patch?.body.title).toBe('Renamed block');
    expect(Object.keys(patch?.body ?? {})).not.toContain('athlete_id');
    expect(Object.keys(patch?.body ?? {})).not.toContain('created_by_account_id');
  });

  test('a double click sends exactly one update', async () => {
    let release: (() => void) | undefined;
    await renderPage({
      blocks: [blockRow()],
      holdWrite: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));

    const save = screen.getByRole('button', { name: 'Save changes' });
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: /Saving/i }));

    expect(writes.filter((write) => write.method === 'PATCH')).toHaveLength(1);

    await act(async () => { release?.(); });
    expect(writes.filter((write) => write.method === 'PATCH')).toHaveLength(1);
  });

  test('a refused edit leaves the form open and says why', async () => {
    await renderPage({
      blocks: [blockRow()],
      writeOk: false,
      writeError: 'A development block needs a stated training emphasis, in the coach\'s own words.',
    });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    expect(screen.getByText(/needs a stated training emphasis/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
  });

  test('every status a coach may choose is offered, and none of them is computed', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));

    const statuses = screen.getAllByLabelText('Status')
      .flatMap((node) => Array.from((node as HTMLSelectElement).options).map((option) => option.value));
    expect(new Set(statuses)).toEqual(new Set(['draft', 'active', 'completed', 'cancelled']));
  });
});

describe('the page invents no training science', () => {
  test('no score, percentage, progress bar, or periodization label anywhere', async () => {
    /* Each of these is named in the order as a thing this slice must not
       produce: workload score, readiness-adjusted volume, ACWR, fatigue
       score, injury-risk score, taper percentage, automatic periodization
       classification, automatic completion. */
    const { container } = { container: document.body };
    await renderPage({ blocks: [blockRow({ status: 'active' })] });
    await pickAthlete('ath-1');

    const text = container.textContent ?? '';
    expect(text).not.toMatch(/\d+%/);
    expect(text).not.toMatch(/workload/i);
    expect(text).not.toMatch(/ACWR/i);
    expect(text).not.toMatch(/fatigue/i);
    expect(text).not.toMatch(/injury risk/i);
    expect(text).not.toMatch(/taper/i);
    expect(text).not.toMatch(/peaking/i);
    expect(text).not.toMatch(/readiness/i);
    expect(container.querySelector('progress')).toBeNull();
    expect(container.querySelector('[role="progressbar"]')).toBeNull();
  });

  test('a block whose window has passed is still whatever the coach set', async () => {
    // "The window has elapsed" and "the plan was carried out" are different
    // claims, and nothing here makes the second one.
    await renderPage({
      blocks: [blockRow({ starts_on: '2020-01-01', ends_on: '2020-02-01', status: 'active' })],
    });
    await pickAthlete('ath-1');

    expect(document.body.querySelector('.badge.badge--cleared')?.textContent).toBe('Active');
    expect(document.body.querySelector('.badge.badge--monitor')).toBeNull();
  });
});


/*
 * WHAT A BLOCK IS PREPARING FOR.
 *
 * Open Question 2 of module 036's engine-unlock proposal, answered (a): an
 * optional link to an existing competition or league event, "as a target date
 * only (name and date, nothing else)".
 *
 * The two things worth a test here are the two ways this could quietly go
 * wrong: a countdown or a taper appearing because a date is now on screen,
 * and a cancelled event being dropped instead of marked -- which would leave a
 * coach planning around a show that is not happening.
 */
function targetOption(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'competition',
    id: 'comp-1',
    name: 'Keystone Open',
    date: '2026-11-14',
    location: 'Altoona, PA',
    sanctioning_body: 'USA Boxing',
    status: 'planned',
    ...overrides,
  };
}

describe('the competition target on a block', () => {
  test('a named target shows its date, location and sanctioning body', async () => {
    await renderPage({ blocks: [blockRow({ target: targetOption() })] });
    await pickAthlete('ath-1');

    expect(screen.getByText('Keystone Open')).toBeTruthy();
    expect(screen.getByText(/November 14, 2026/)).toBeTruthy();
    expect(screen.getByText(/Altoona, PA/)).toBeTruthy();
    expect(screen.getByText(/USA Boxing/)).toBeTruthy();
  });

  test('a wrestling event shows no sanctioning body, because that table has no such column', async () => {
    // "Where stored" is the rule. Inventing a body would be the failure.
    await renderPage({
      blocks: [blockRow({
        target: targetOption({
          kind: 'wrestling_event',
          id: 'evt-1',
          name: 'Punxsutawney Duals',
          sanctioning_body: null,
        }),
      })],
    });
    await pickAthlete('ath-1');

    expect(screen.getByText('Punxsutawney Duals')).toBeTruthy();
    expect(screen.getByText(/Wrestling event/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/USA Boxing|sanction/i);
  });

  test('a block with no target says so, rather than showing an empty event', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/No event named/i)).toBeTruthy();
  });

  test('a cancelled event stays on the block and is called cancelled', async () => {
    await renderPage({
      blocks: [blockRow({ target: targetOption({ status: 'cancelled' }) })],
    });
    await pickAthlete('ath-1');

    expect(screen.getByText('Keystone Open')).toBeTruthy();
    expect(screen.getByText(/This event was cancelled/i)).toBeTruthy();
  });

  test('choosing a target sends the kind and id the server offered', async () => {
    await renderPage({ blocks: [blockRow()], targetOptions: [targetOption()] });
    await pickAthlete('ath-1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Change what this block is preparing for'), {
        target: { value: 'competition:comp-1' },
      });
    });

    const patch = writes.find((write) => write.method === 'PATCH');
    expect(patch?.body).toEqual({ block_id: 'blk-1', target: { kind: 'competition', id: 'comp-1' } });
  });

  test('choosing "No event" clears the target explicitly', async () => {
    await renderPage({
      blocks: [blockRow({ target: targetOption() })],
      targetOptions: [targetOption()],
    });
    await pickAthlete('ath-1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Change what this block is preparing for'), {
        target: { value: '' },
      });
    });

    const patch = writes.find((write) => write.method === 'PATCH');
    expect(patch?.body).toEqual({ block_id: 'blk-1', target: null });
  });

  test('the submitted target is looked up, not parsed out of the select value', async () => {
    /* The option value is `kind:id`, and an id may itself contain a colon --
       nothing constrains these ids to avoid one. Splitting the string would
       send the id truncated at the first colon, filing the plan against a
       different fixture or none. The page resolves the value against the list
       the server sent instead, which is also what stops a client-composed id
       ever reaching the route.

       Written with a colon-bearing id on purpose: a test using a plain id
       passes against a naive split and proves nothing. */
    const awkward = targetOption({ id: 'comp:2026:keystone', name: 'Keystone Open' });
    await renderPage({ blocks: [blockRow()], targetOptions: [awkward] });
    await pickAthlete('ath-1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Change what this block is preparing for'), {
        target: { value: 'competition:comp:2026:keystone' },
      });
    });

    const patch = writes.find((write) => write.method === 'PATCH');
    expect(patch?.body.target).toEqual({ kind: 'competition', id: 'comp:2026:keystone' });
  });

  test('a selection the picker never offered sends no invented id', async () => {
    await renderPage({ blocks: [blockRow()], targetOptions: [targetOption()] });
    await pickAthlete('ath-1');

    const picker = screen.getByLabelText('Change what this block is preparing for') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(picker, { target: { value: 'competition:comp-not-offered' } });
    });

    const patch = writes.find((write) => write.method === 'PATCH');
    expect(patch?.body.target).not.toEqual({ kind: 'competition', id: 'comp-not-offered' });
  });

  test('an unrecorded location and body leave no empty fields behind', async () => {
    /* Both tables default location to '' and external_competitions defaults
       sanctioning_body to '', so a blank is an ABSENCE. Rendering it anyway
       leaves a dangling separator and an empty slot that reads as data the
       gym has and did not show. */
    await renderPage({
      blocks: [blockRow({
        target: targetOption({ name: 'Club Show', location: '', sanctioning_body: null }),
      })],
    });
    await pickAthlete('ath-1');

    const line = screen.getByText(/Competition ·/).textContent ?? '';
    expect(line).toMatch(/Competition · November 14, 2026$/);
    expect(line).not.toMatch(/·\s*$/);
    expect(line).not.toMatch(/·\s+·/);
  });

  test('a cancelled fixture stays selectable, marked, so a coach can retarget away from it', async () => {
    await renderPage({
      blocks: [blockRow()],
      targetOptions: [targetOption({ status: 'cancelled' })],
    });
    await pickAthlete('ath-1');

    const picker = screen.getByLabelText('Change what this block is preparing for') as HTMLSelectElement;
    expect(Array.from(picker.options).map((option) => option.textContent).join(' ')).toMatch(/cancelled/);
  });

  test('a failed picker read is not rendered as "no competitions scheduled"', async () => {
    await renderPage({ blocks: [blockRow()], targetOptionsOk: false });
    await pickAthlete('ath-1');

    expect(screen.getByText(/could not be loaded, so there is nothing to choose/i)).toBeTruthy();
    expect(screen.queryByText(/No competition or league event has been recorded/i)).toBeNull();
  });

  test('a gym with genuinely nothing on the calendar is told that, distinctly', async () => {
    await renderPage({ blocks: [blockRow()], targetOptions: [] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/No competition or league event has been recorded/i)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded, so there is nothing to choose/i)).toBeNull();
  });

  test('naming a target still invents no training science', async () => {
    /* The risk this whole slice carries: a date on screen invites a countdown,
       and a countdown invites a taper. Neither competition table holds
       anything either could honestly be built from. */
    await renderPage({
      blocks: [blockRow({ target: targetOption() })],
      targetOptions: [targetOption()],
    });
    await pickAthlete('ath-1');

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\d+%/);
    expect(text).not.toMatch(/weeks out|peak week|taper|workload|ACWR|fatigue|injury risk/i);
    expect(document.body.querySelector('progress')).toBeNull();
    expect(document.body.querySelector('[role="progressbar"]')).toBeNull();
  });
});

/*
 * A SLOW READ FOR THE WRONG CHILD.
 *
 * Review finding on #771 (P1), verified and confirmed. Nothing on a block
 * card names its athlete, and the edit and target controls submit only a
 * block id -- so a coach authorised for two children who switched athletes
 * mid-read could have been editing A's plan while the picker said B, with
 * nothing on screen disagreeing. The server would have accepted every one of
 * those writes, because the coach IS authorised for A.
 *
 * CoachWorkspace already carries this guard (reviewAthleteRef) for the same
 * reason on the same shape of read. This file should have copied it.
 */
describe('a block list never lands under the wrong athlete', () => {
  /** A stub whose per-athlete reads resolve only when released, so the two
   *  can be finished out of order -- which is the whole scenario. */
  function installOrderedFetch(release: Record<string, () => void>) {
    writes.length = 0;
    const pending: Record<string, (value: Response) => void> = {};
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/coach/athletes')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, items: ROSTER }) } as Response;
      }
      if (url.includes('targets=options')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, options: [] }) } as Response;
      }
      if (url.includes('/api/pilot/coach/development-blocks') && (init?.method ?? 'GET') === 'GET') {
        const athlete = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
        return new Promise<Response>((resolve) => {
          pending[athlete] = resolve;
          release[athlete] = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              blocks: [blockRow({ block_id: `blk-${athlete}`, athlete_id: athlete, title: `Plan for ${athlete}` })],
            }),
          } as Response);
        });
      }
      writes.push({ method: init?.method ?? 'GET', url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      return { ok: true, status: 200, json: async () => ({ ok: true, block: blockRow() }) } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return { fetchMock, pending };
  }

  test("a late answer for the previous athlete never renders under the current one", async () => {
    const release: Record<string, () => void> = {};
    installOrderedFetch(release);
    await act(async () => { render(<CoachDevelopmentBlocksPage />); });

    // Ask for ath-1, then switch to ath-2 before ath-1 answers.
    await pickAthlete('ath-1');
    await pickAthlete('ath-2');

    // ath-2 answers first, then the stale ath-1 answer arrives.
    await act(async () => { release['ath-2']?.(); });
    await act(async () => { release['ath-1']?.(); });

    expect(screen.getByText('Plan for ath-2')).toBeTruthy();
    expect(screen.queryByText('Plan for ath-1')).toBeNull();
  });

  test('a late FAILURE for the previous athlete does not blank the current one', async () => {
    // The error path needs the same guard: an unrelated failure must not
    // replace a panel that loaded correctly with "could not be read".
    writes.length = 0;
    let failPrevious: (() => void) | undefined;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/coach/athletes')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, items: ROSTER }) } as Response;
      }
      if (url.includes('targets=options')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, options: [] }) } as Response;
      }
      if (url.includes('/api/pilot/coach/development-blocks') && (init?.method ?? 'GET') === 'GET') {
        const athlete = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
        if (athlete === 'ath-1') {
          return new Promise<Response>((_resolve, reject) => { failPrevious = () => reject(new Error('slow')); });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, blocks: [blockRow({ block_id: 'blk-2', title: 'Plan for ath-2' })] }),
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;

    await act(async () => { render(<CoachDevelopmentBlocksPage />); });
    await pickAthlete('ath-1');
    await pickAthlete('ath-2');
    await act(async () => { failPrevious?.(); });

    expect(screen.getByText('Plan for ath-2')).toBeTruthy();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  // 16E-F3 (ADULTCOACH-1): a plan SAVE for athlete A that finishes after the
  // coach has moved to B must never leave B's plans on "Loading plans...",
  // whether it succeeds or fails, and whether it lands before or after B's read.
  describe.each([
    ['succeeds', true, 'before'],
    ['succeeds', true, 'after'],
    ['fails', false, 'before'],
    ['fails', false, 'after'],
  ])('a plan save that %s (%s) and finishes %s B\'s read', (_label, saveOk, order) => {
    test("B's plans load and stay", async () => {
      let finishSave: () => void = () => undefined;
      let releaseB: () => void = () => undefined;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.includes('/api/pilot/coach/athletes')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, items: ROSTER }) } as Response;
        }
        if (url.includes('targets=options')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, options: [] }) } as Response;
        }
        if (url.includes('/api/pilot/coach/development-blocks') && method === 'GET') {
          const athlete = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
          const answer = {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, blocks: [blockRow({ block_id: `blk-${athlete}`, athlete_id: athlete, title: `Plan for ${athlete}` })] }),
          } as Response;
          if (athlete !== 'ath-2') return answer;
          return new Promise<Response>((resolve) => { releaseB = () => resolve(answer); });
        }
        if (url.includes('/api/pilot/coach/development-blocks') && method === 'POST') {
          return new Promise<Response>((resolve) => {
            finishSave = () => resolve({
              ok: saveOk,
              status: saveOk ? 200 : 500,
              json: async () => (saveOk ? { ok: true, block: blockRow() } : { error: 'No.' }),
            } as Response);
          });
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }) as unknown as typeof fetch;

      await act(async () => { render(<CoachDevelopmentBlocksPage />); });
      await pickAthlete('ath-1');
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'T' } });
      fireEvent.change(screen.getByLabelText('Training emphasis'), { target: { value: 'E' } });
      fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-09-01' } });
      fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: '2026-10-13' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save plan' })); });

      await pickAthlete('ath-2');
      expect(screen.getByText('Loading plans...')).toBeTruthy();

      if (order === 'before') await act(async () => { finishSave(); });
      await act(async () => { releaseB(); });
      if (order === 'after') await act(async () => { finishSave(); });

      expect(screen.getByText('Plan for ath-2')).toBeTruthy();
      expect(screen.queryByText('Loading plans...')).toBeNull();
      expect(screen.queryByText('Plan for ath-1')).toBeNull();
    });
  });

  test('the previous list is off screen for the whole flight of the new read', async () => {
    /* The property that matters: while B's read is in flight, A's blocks are
       not on screen under B's name. It is the 'loading' state that provides
       this -- the list renders only in 'loaded' -- which a mutation test
       established by deleting a redundant setBlocks([]) and breaking nothing.
       So this asserts the state machine, not the belt-and-braces line that
       used to sit beside it. */
    const release: Record<string, () => void> = {};
    installOrderedFetch(release);
    await act(async () => { render(<CoachDevelopmentBlocksPage />); });

    await pickAthlete('ath-1');
    await act(async () => { release['ath-1']?.(); });
    expect(screen.getByText('Plan for ath-1')).toBeTruthy();

    await pickAthlete('ath-2');

    // B's read has not answered yet, and A's plan is already gone.
    expect(screen.queryByText('Plan for ath-1')).toBeNull();
    expect(screen.getByText('Loading plans...')).toBeTruthy();

    await act(async () => { release['ath-2']?.(); });
    expect(screen.getByText('Plan for ath-2')).toBeTruthy();
  });
});

describe('objectives: what a block is trying to move', () => {

/* The sessions panel renders inline here and behind a toggle once #843 makes
   the block panels lazy. Both are correct; a test that reaches the session
   card has to work either way, so it opens the panel when there is one to
   open and does nothing when the card is already on screen. */
async function openSessionsPanel() {
  const toggle = screen.queryByRole('button', { name: 'Sessions' });
  if (!toggle) return;
  await act(async () => {
    fireEvent.click(toggle);
  });
}

  async function openObjectives(stubs: Stubs = {}) {
    const fetchMock = await renderPage({ blocks: [blockRow()], ...stubs });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });
    return fetchMock;
  }

  test('nothing is read until a coach opens the panel', async () => {
    /* A dozen blocks on screen must not mean a dozen extra reads, and each
       one is a separate authorization decision at the route. Only the opened
       block is fetched. */
    const fetchMock = await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    const before = fetchMock.mock.calls.map((call) => String(call[0]));
    /* Scoped to the OBJECTIVES endpoint, which is what this test is about.
       It matched any url carrying `block_id=blk-1`, which was unambiguous
       when objectives were the only per-block read; the session-block-link
       panel added by the plan-to-session slice is a second one, and it loads
       with the card rather than behind a button, so the broad matcher caught
       an endpoint this test was never asserting about.

       The property itself is unchanged and still holds: opening a block does
       not read its objectives until a coach asks for them.

       NOTE THE TENSION THIS EXPOSES, because it is real and is not resolved
       here: the comment above says a dozen blocks must not mean a dozen extra
       reads, and the sessions panel currently does exactly that -- one read
       per block, eagerly, on every roster load. Objectives avoid it by
       sitting behind a toggle; sessions render inline, so making them lazy is
       a UI change rather than a loader change. Worth doing, and worth doing
       deliberately rather than inside a merge. */
    expect(before.some((url) => url.includes('development-block-objectives?block_id=blk-1'))).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });

    const after = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(after.some((url) => url.includes('development-block-objectives?block_id=blk-1'))).toBe(true);
  });

  test('a failed read is not rendered as "this block has no objectives"', async () => {
    await openObjectives({ objectivesOk: false });

    expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.queryByText(/Nothing recorded yet/i)).toBeNull();
  });

  test('a block with genuinely none is told that, distinctly', async () => {
    await openObjectives({ objectives: [] });

    expect(screen.getByText(/Nothing recorded yet/i)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/i)).toBeNull();
  });

  /* ONE LOADER'S FAILURE MUST NOT DELETE ANOTHER LOADER'S SUCCESS.
     
     Two loaders share objectivesByBlock and track two different status maps:
     loadObjectives (/development-block-objectives, objectivesState) and
     loadObjectivesForBlock (/session-objective-links, objectivesStateByBlock).
     The second used to clear objectivesByBlock in its catch -- the right
     instinct ("a failed read is not 'this block has no objectives'") applied
     to the wrong map.
     
     So a 503 on the session-objective-links read emptied a list the OTHER
     read had successfully filled, while that panel still saw its own status
     as 'loaded'. The block's objectives panel then rendered "Nothing recorded
     yet" for a block with three objectives: a failed read on one surface
     reported as a fact about the plan on another. */
  test('a failed read-back does not empty the objectives panel beside it', async () => {
    /* THE SEQUENCE IS A COACH DOING THEIR JOB, and it ends in the panel
       reporting a plan that is there as absent -- immediately after a write
       that SUCCEEDED, which is the worst possible moment to be told there is
       nothing recorded.

         1. open the Objectives panel. loadObjectives succeeds and fills
            objectivesByBlock with three objectives.
         2. mark one on a session. The write succeeds.
         3. loadObjectivesForBlock runs as the read-back and 503s.
         4. its catch used to clear objectivesByBlock -- the map belonging to
            step 1's successful read -- while that panel's own status map
            still said 'loaded'.
         5. the panel renders "Nothing recorded yet" for a block with three
            objectives.

       The stubs object is mutated between steps rather than fixed at render,
       because the two reads have to disagree and they cannot do that while
       one flag drives both. */
    const stubs: Stubs = {
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [
        objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.' }),
        objectiveRow({ objective_id: 'obj-b', domain: 'mental', objective: 'Settle after a clean shot.' }),
        objectiveRow({ objective_id: 'obj-c', domain: 'nutrition_body_composition', objective: 'Eat before the session.' }),
      ],
      objectiveLinks: [],
    };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });

    // Step 1 landed: the panel has the plan.
    expect(document.body.textContent ?? '').toContain('Settle after a clean shot.');

    // The session card carries the marking controls. Its read succeeds here.
    await openSessionsPanel();

    // From here the read-back fails. The write itself still succeeds.
    stubs.sessionObjectivesOk = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Not marked: Stop drifting to the ropes.' }));
    });

    /* All three still on screen. Under the shipped catch the panel is empty
       here and says the block has nothing recorded. */
    const body = document.body.textContent ?? '';
    expect(body).toContain('Stop drifting to the ropes.');
    expect(body).toContain('Settle after a clean shot.');
    expect(body).toContain('Eat before the session.');
    expect(screen.queryByText(/Nothing recorded yet/i)).toBeNull();
  });

  test('and the surface that DID fail still says so', async () => {
    /* Rendered from the SESSION side, because that is the surface whose read
       failed. It needs a linked session to have a card to say it in. */
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.' })],
      objectivesOk: true,
      sessionObjectivesOk: false,
    });
    await pickAthlete('ath-1');
    await openSessionsPanel();

    /* The other half of the same rule. Keeping the data is only honest while
       the surface whose read failed still reports that nobody could look --
       otherwise this becomes stale data rendered as fresh, which is the
       failure the clearing was reaching for. */
    expect(screen.getByText(/objectives could not be read/i)).toBeTruthy();
    // And no marking control, since there is nothing established to mark.
    expect(screen.queryByRole('button', { name: /^Not marked:/ })).toBeNull();
  });

  test('the coach\'s sentence is read back exactly as written', async () => {
    await openObjectives({
      objectives: [objectiveRow({ objective: '  Keep the jab honest  in the third.' })],
    });

    /* Asserted on textContent rather than through getByText, which
       normalizes runs of whitespace and so cannot express "exactly". The
       double space is the point: the coach typed it and the screen does not
       tidy it away. */
    const paragraphs = Array.from(document.querySelectorAll('p'))
      .map((node) => node.textContent ?? '');
    expect(paragraphs).toContain('  Keep the jab honest  in the third.');
  });

  test('the domain picker offers what the ROUTE served, under human labels', async () => {
    await openObjectives();

    const picker = screen.getByLabelText('Domain') as HTMLSelectElement;
    const values = Array.from(picker.options).map((option) => option.value).filter(Boolean);
    expect(values).toEqual(SERVED_DOMAINS);
    // Labelled, not passed through as stored slugs.
    expect(Array.from(picker.options).map((option) => option.text))
      .toContain('Nutrition & body composition');
    expect(Array.from(picker.options).map((option) => option.text))
      .not.toContain('nutrition_body_composition');
  });

  test('a failed domain read is not rendered as "there are no domains"', async () => {
    await openObjectives({ domainsOk: false });

    expect(screen.getByText(/domains could not be loaded/i)).toBeTruthy();
    expect(screen.queryByLabelText('Domain')).toBeNull();
  });

  test('adding one sends the block, the domain and the words, and nothing else', async () => {
    await openObjectives();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'conditioning' } });
      fireEvent.change(screen.getByLabelText('What this is trying to move'), {
        target: { value: 'Three hard rounds without the pace dropping.' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add objective' }));
    });

    const write = writes.find((entry) => entry.method === 'POST');
    expect(write?.body).toEqual({
      block_id: 'blk-1',
      domain: 'conditioning',
      objective: 'Three hard rounds without the pace dropping.',
      status: 'draft',
    });
    // No athlete id, no organization, no author: the route takes all three
    // from the session and this screen has no business sending them.
    expect(Object.keys(write?.body ?? {})).not.toContain('athlete_id');
    expect(Object.keys(write?.body ?? {})).not.toContain('organization_id');
    expect(Object.keys(write?.body ?? {})).not.toContain('created_by_account_id');
  });

  test('a refused objective shows the server\'s own words', async () => {
    await openObjectives({
      objectiveWriteOk: false,
      objectiveWriteError: 'An objective needs to say what it is, in the coach\'s own words.',
    });

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'technical' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add objective' }));
    });

    expect(screen.getByText(/needs to say what it is/i)).toBeTruthy();
  });

  test('moving one sends only the id and the new status', async () => {
    await openObjectives({ objectives: [objectiveRow()] });

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Objective status'), { target: { value: 'completed' } });
    });

    const patch = writes.find((entry) => entry.method === 'PATCH');
    expect(patch?.body).toEqual({ objective_id: 'obj-1', status: 'completed' });
    // The domain and the sentence are not patchable, and the screen offers no
    // control that would send them.
    expect(Object.keys(patch?.body ?? {})).not.toContain('domain');
    expect(Object.keys(patch?.body ?? {})).not.toContain('objective');
  });

  test('the panel invents no roll-up, no proportion and no grade', async () => {
    /* THE REFUSAL THAT IS TEMPTING RATHER THAN OBVIOUS. Five objectives with
       three completed is a count anyone could render, and rendering it turns
       a coach's plan into a score about a child. Whether a block went well is
       a coach's judgment; the count is not it. */
    await openObjectives({
      objectives: [
        objectiveRow({ objective_id: 'obj-1', status: 'completed' }),
        objectiveRow({ objective_id: 'obj-2', status: 'completed' }),
        objectiveRow({ objective_id: 'obj-3', status: 'completed', domain: 'mental' }),
        objectiveRow({ objective_id: 'obj-4', status: 'draft', domain: 'physical' }),
        objectiveRow({ objective_id: 'obj-5', status: 'cancelled', domain: 'recovery_load' }),
      ],
    });

    /* SCOPED TO THE PANEL, not to the document. The page header contains the
       sentence "It does not score it, grade it, or move it along on its own"
       -- its own promise not to do this -- so a body-wide substring check
       fails on the disclaimer rather than on a defect. The claim under test
       is about what the objectives panel renders. */
    const panel = screen.getAllByLabelText('Objective status')[0]
      .closest('ul') as HTMLElement;
    const text = (panel.textContent ?? '').toLowerCase();

    // No count of completed objectives, in any of the shapes one takes.
    expect(text).not.toMatch(/\b3\s*(of|\/|out of)\s*5\b/);
    expect(text).not.toMatch(/\d+\s*%/);
    /* 'progress' is deliberately NOT in this list: 'sparring & live
       progression' is a real Full Spectrum domain and a blunt substring check
       would fail on the vocabulary itself. The progress INDICATOR is asserted
       structurally below, which is the actual claim. */
    for (const forbidden of [
      'score', 'rating', 'grade', 'adherence', 'compliance', 'on track', 'behind',
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(panel.querySelector('progress')).toBeNull();
    expect(panel.querySelector('[role="progressbar"]')).toBeNull();
    expect(panel.querySelector('meter')).toBeNull();
  });

  test('a body-composition objective renders like any other, with no extra apparatus', async () => {
    /* Admitted by owner decision 2026-08-28. It is a domain label on a
       sentence a coach wrote -- there is no weight field, no target number
       and no chart, and this asserts the screen adds none. */
    await openObjectives({
      objectives: [objectiveRow({
        domain: 'nutrition_body_composition',
        objective: 'Eat a real breakfast before morning conditioning.',
      })],
    });

    /* getAllByText, because the label legitimately appears twice: once
       naming this objective's domain and once as an option in the picker
       below it. */
    expect(screen.getAllByText('Nutrition & body composition').length).toBeGreaterThan(0);
    expect(screen.getByText('Eat a real breakfast before morning conditioning.')).toBeTruthy();
    const body = (document.body.textContent ?? '').toLowerCase();
    for (const forbidden of ['kg', 'lbs', 'weight class', 'body fat', 'bmi', 'target weight']) {
      expect(body).not.toContain(forbidden);
    }
  });

  test('closing the panel stops rendering the objectives', async () => {
    await openObjectives({ objectives: [objectiveRow()] });

    expect(screen.getByText(/Jab off the back foot/i)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hide objectives' }));
    });

    expect(screen.queryByText(/Jab off the back foot/i)).toBeNull();
  });
});

describe('attribution names a person', () => {
  test('the resolved name is shown, not the account id', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/Written by Coach Rivera/)).toBeTruthy();
    // The id was what this line used to print, and it is not attribution.
    expect(document.body.textContent ?? '').not.toContain('acct-coach-a');
  });

  test('a block whose name did not resolve reads as the floor phrase, never the id', async () => {
    /* OD-2026-10-06-025, "Show coach name, hide ID": a raw account id is never
       shown. This test used to pin the id as the fallback ("an ugly true string
       beats a line that quietly reads Written by with nothing after"); the route's own floor
       phrase says the same thing without printing the id. */
    const withoutName: Record<string, unknown> = { ...blockRow() };
    delete withoutName.created_by_name;
    await renderPage({ blocks: [withoutName] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/Written by Your coach/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('acct-coach-a');
  });

  test('a linked session is attributed to the name the route resolved, never the id', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [
        sessionRow({ run_id: 'run-1', linked_by_name: 'Coach Rivera' }),
        sessionRow({ run_id: 'run-2', delivered_on: '2026-09-15' }),
      ],
    });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.getByText('Linked by Coach Rivera')).toBeTruthy();
    // A row from a server that sent no name reads as the floor phrase.
    expect(screen.getByText('Linked by Your coach')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('acct-coach-a');
  });
});

/*
 * PLAN -> SESSION: which delivered sessions a coach says worked this block.
 *
 * Two properties are worth a test here and the rest belongs to the route:
 *
 *   1. nothing is counted. The build order's NEXT slice is plan-versus-actual,
 *      and the moment sessions are countable against a plan a "4 of 12" or a
 *      coverage bar is one aggregate away -- a figure about a coach's work
 *      with a child, assembled out of links nobody validated. Asserting its
 *      absence is how it stays absent.
 *   2. a failed read is never rendered as "no session worked this block". A
 *      coach who believes that re-links sessions that are already linked, or
 *      concludes the plan was never delivered against.
 */
describe('the sessions panel counts nothing', () => {
  test('linked sessions show what the run recorded, and no total or coverage figure', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [
        sessionRow({ run_id: 'run-1', what_worked: 'Guard held up in round three.' }),
        sessionRow({ run_id: 'run-2', delivered_on: '2026-09-15', what_did_not: 'Body work faded.' }),
      ],
    });
    await pickAthlete('ath-1');
    await openSessions();

    // Both sessions render, with the run's own words carried through.
    expect(screen.getByText('What worked: Guard held up in round three.')).toBeTruthy();
    expect(screen.getByText('What did not: Body work faded.')).toBeTruthy();

    const body = document.body.textContent ?? '';
    // No count of them, and no figure derived from them.
    expect(body).not.toMatch(/\d+\s*of\s*\d+/);
    expect(body).not.toMatch(/\d+\s*%/);
    expect(body).not.toMatch(/coverage|adherence|compliance|on track|behind/i);
    expect(document.querySelectorAll('progress')).toHaveLength(0);
    expect(document.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
  });

  test('a run field the coach left blank shows no heading at all', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ what_worked: '', what_did_not: '', deviation_note: '' })],
    });
    await pickAthlete('ath-1');
    await openSessions();

    // The session is there...
    expect(screen.getByText('Tuesday Technical')).toBeTruthy();
    // ...and an empty heading over nothing would suggest the session had no
    // account of itself rather than that the field was left blank.
    const body = document.body.textContent ?? '';
    expect(body).not.toContain('What worked:');
    expect(body).not.toContain('What did not:');
    expect(body).not.toContain('Deviation:');
    expect(body).not.toContain('null');
    expect(body).not.toContain('undefined');
  });

  test('a failed session read is not rendered as "no session worked this block"', async () => {
    await renderPage({ blocks: [blockRow()], linkedSessionsOk: false });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.getByText(/linked sessions could not be read/i)).toBeTruthy();
    expect(screen.queryByText(/No session has been linked to this block yet/i)).toBeNull();
  });

  test('a genuinely empty list says so, and is not the same message', async () => {
    await renderPage({ blocks: [blockRow()], linkedSessions: [] });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.getByText(/No session has been linked to this block yet/i)).toBeTruthy();
    expect(screen.queryByText(/linked sessions could not be read/i)).toBeNull();
  });

  test('a failed picker read is not rendered as "no sessions have been delivered"', async () => {
    await renderPage({ blocks: [blockRow()], runOptionsOk: false });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.getByText(/list of delivered sessions could not be read/i)).toBeTruthy();
    expect(screen.queryByText(/No session has been delivered and finished/i)).toBeNull();
  });
});

// RUNS-1 (REVIEW-3P 26C-F5, 26C-F6): the picker tells two runs of one plan on one day apart, and
// reaches runs older than the first fifty, with a day filter applied by the route before its cap.
describe('the session picker tells runs apart and reaches older ones', () => {
  const optionTexts = () => Array.from((screen.getByLabelText('Link a session') as HTMLSelectElement).options)
    .map((option) => option.textContent);

  test('two runs of one plan on one day differ by start time, class and who ran it', async () => {
    await renderPage({
      blocks: [blockRow()],
      runOptions: [
        runOptionRow({ run_id: 'run-late', started_at: '2026-09-08T22:00:00.000Z', class_title: 'Evening class', delivered_by_name: 'Coach B', delivered_by_me: false }),
        runOptionRow({ run_id: 'run-early', started_at: '2026-09-08T16:00:00.000Z', class_title: null, delivered_by_name: 'Coach A', delivered_by_me: true }),
        runOptionRow({ run_id: 'run-legacy', started_at: null }),
      ],
    });
    await pickAthlete('ath-1');
    await openSessions();

    const [, late, early, legacy] = optionTexts();
    // 22:00Z and 16:00Z are 6:00 PM and 12:00 PM at the gym (America/New_York in September).
    expect(late).toBe('Tuesday Technical — September 8, 2026, 6:00 PM · Evening class · Run by Coach B');
    expect(early).toBe('Tuesday Technical — September 8, 2026, 12:00 PM · You');
    // No start instant on record: no time is shown, never a made-up one.
    expect(legacy).toBe('Tuesday Technical — September 8, 2026');
    expect(late).not.toBe(early);
  });

  test('the day comes from the start instant in gym time, not the recorded date, when they differ', async () => {
    // 00:30Z on the 9th is 8:30 PM on the 8th at the gym; delivered_on carries the database's 9th.
    await renderPage({
      blocks: [blockRow()],
      runOptions: [runOptionRow({ run_id: 'run-evening', delivered_on: '2026-09-09', started_at: '2026-09-09T00:30:00.000Z' })],
    });
    await pickAthlete('ath-1');
    await openSessions();
    expect(optionTexts()[1]).toBe('Tuesday Technical — September 8, 2026, 8:30 PM');
  });

  test('while the first page for a new day is read, the picker says it is loading and the day field stays', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await renderPage({
      blocks: [blockRow()],
      runOptionsByUrl: (url) => (url.includes('on_or_before=') ? { runs: [runOptionRow({ run_id: 'run-old' })], has_more: false } : { runs: [runOptionRow()], has_more: false }),
    });
    await pickAthlete('ath-1');
    await openSessions();
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('on_or_before=')) await held;
      return realFetch(input, init);
    }) as unknown as typeof fetch;

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Delivered on or before'), { target: { value: '2026-01-31' } });
    });
    expect(screen.getByText('Loading delivered sessions…')).toBeTruthy();
    expect(screen.queryByLabelText('Link a session')).toBeNull();
    expect(screen.getByLabelText('Delivered on or before')).toBeTruthy();

    await act(async () => {
      release();
      await held;
    });
    expect(await screen.findByLabelText('Link a session')).toBeTruthy();
    expect(screen.queryByText('Loading delivered sessions…')).toBeNull();
  });

  test('"Show older sessions" reads the page after the last run shown and appends it', async () => {
    const urls: string[] = [];
    await renderPage({
      blocks: [blockRow()],
      runOptionsByUrl: (url) => {
        urls.push(url);
        return url.includes('before=run-2')
          ? { runs: [runOptionRow({ run_id: 'run-3', script_name: 'Old plan' })], has_more: false }
          : { runs: [runOptionRow({ run_id: 'run-1' }), runOptionRow({ run_id: 'run-2' })], has_more: true };
      },
    });
    await pickAthlete('ath-1');
    await openSessions();
    expect(optionTexts()).toHaveLength(3);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older sessions' }));
    });

    expect(urls.some((url) => url.includes('runs=options') && url.includes('before=run-2'))).toBe(true);
    const texts = optionTexts();
    expect(texts).toHaveLength(4);
    expect(texts[3]).toMatch(/^Old plan — /);
    // Nothing older: the button goes.
    expect(screen.queryByRole('button', { name: 'Show older sessions' })).toBeNull();
  });

  test('a failed "show older" read says so and keeps the runs already offered', async () => {
    await renderPage({
      blocks: [blockRow()],
      runOptionsByUrl: (url) => (url.includes('before=')
        ? 'fail'
        : { runs: [runOptionRow({ run_id: 'run-1' })], has_more: true }),
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older sessions' }));
    });

    expect(screen.getByText(/Older sessions could not be read just now/)).toBeTruthy();
    expect(optionTexts()).toHaveLength(2);
  });

  test('the day filter re-reads the first page with on_or_before and says when nothing matches', async () => {
    const urls: string[] = [];
    await renderPage({
      blocks: [blockRow()],
      runOptionsByUrl: (url) => {
        urls.push(url);
        return url.includes('on_or_before=') ? { runs: [], has_more: false } : { runs: [runOptionRow()], has_more: false };
      },
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Delivered on or before'), { target: { value: '2026-01-31' } });
    });

    expect(urls.some((url) => url.includes('on_or_before=2026-01-31') && !url.includes('before=run'))).toBe(true);
    expect(screen.getByText(/No finished session was delivered on or before that day/)).toBeTruthy();
    expect(screen.queryByLabelText('Link a session')).toBeNull();
  });
});

describe('linking a session to a block', () => {
  test('the submitted run is looked up, not parsed out of the select value', async () => {
    // A run id containing the separator the label uses. A build that split the
    // option's text would send a truncated id, and this is the fixture that
    // catches it.
    await renderPage({
      blocks: [blockRow()],
      runOptions: [runOptionRow({ run_id: 'run — with — dashes' })],
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), {
        target: { value: 'run — with — dashes' },
      });
    });

    const link = writes.find((entry) => entry.method === 'POST' && 'run_id' in entry.body);
    expect(link?.body).toEqual({ run_id: 'run — with — dashes', block_id: 'blk-1' });
  });

  test('the block id comes from the card, and no athlete or organization is sent', async () => {
    await renderPage({ blocks: [blockRow({ block_id: 'blk-9' })] });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), { target: { value: 'run-1' } });
    });

    const link = writes.find((entry) => entry.method === 'POST' && 'run_id' in entry.body);
    expect(link?.body.block_id).toBe('blk-9');
    // The session decides both, and the route reads neither from the body.
    expect(link?.body).not.toHaveProperty('athlete_id');
    expect(link?.body).not.toHaveProperty('organization_id');
  });

  test('linking something already linked says so rather than claiming a new link', async () => {
    await renderPage({ blocks: [blockRow()], linkCreated: false });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), { target: { value: 'run-1' } });
    });

    expect(screen.getByText('Already linked.')).toBeTruthy();
    expect(screen.queryByText('Session linked.')).toBeNull();
  });

  test('a refused link shows the server\'s own reason', async () => {
    await renderPage({
      blocks: [blockRow()], linkOk: false, linkError: 'Session not found.',
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), { target: { value: 'run-1' } });
    });

    expect(screen.getByText('Session not found.')).toBeTruthy();
  });

  test('unlinking sends both ids and removes the statement, not the session', async () => {
    await renderPage({ blocks: [blockRow()], linkedSessions: [sessionRow()] });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    });

    /* Both ids, asserted from the URL rather than from "a DELETE happened":
       an unlink that sent the wrong run, or dropped the block id, would pass
       the weaker check while removing somebody else's link. */
    const removal = writes.find((entry) => entry.method === 'DELETE');
    expect(removal?.url).toContain('run_id=run-1');
    expect(removal?.url).toContain('block_id=blk-1');

    // The session record itself is never touched -- only the claim that it
    // belonged to this plan.
    expect(writes.some((entry) => entry.url.includes('/session-scripts'))).toBe(false);
  });
});

/*
 * WHICH OBJECTIVES A SESSION ADDRESSED — the build order's second bullet, and
 * the last piece of PR F.
 *
 * Two properties, and the first is the one this whole slice is shaped around:
 *
 *   1. nothing is counted. Objectives carry a DOMAIN, so a tally here is one
 *      step from a per-domain coverage chart about a child's training, and a
 *      step further from an objective completed because enough sessions
 *      pointed at it. An objective with no mark means nobody recorded one --
 *      never that the domain was neglected.
 *   2. an unmarked objective is still shown. A coach has to see what the class
 *      did NOT touch in order to mark it, and a list of only the marked ones
 *      would be a summary of itself.
 */
describe('marking the objectives a session addressed', () => {
  test('every objective is listed, marked and unmarked alike, with no count', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [
        objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.' }),
        objectiveRow({ objective_id: 'obj-b', domain: 'mental', objective: 'Settle after a clean shot.' }),
        objectiveRow({ objective_id: 'obj-c', domain: 'nutrition_body_composition', objective: 'Eat before the session.' }),
      ],
      objectiveLinks: [{ run_id: 'run-1', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }],
    });
    await pickAthlete('ath-1');
    await openSessions();

    // The marked one and the two unmarked ones all render.
    expect(screen.getByRole('button', { name: 'Addressed: Stop drifting to the ropes.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not marked: Settle after a clean shot.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not marked: Eat before the session.' })).toBeTruthy();

    const body = document.body.textContent ?? '';
    // No tally of any kind. "1 of 3" and a nutrition domain reading zero are
    // the two shapes this refuses.
    expect(body).not.toMatch(/\d+\s*of\s*\d+/);
    expect(body).not.toMatch(/\d+\s*%/);
    expect(body).not.toMatch(/coverage|adherence|tally|neglect/i);
    expect(document.querySelectorAll('progress')).toHaveLength(0);
  });

  test('the marked state is the stored link, not a local guess', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' }), sessionRow({ run_id: 'run-2', delivered_on: '2026-09-15' })],
      objectives: [objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.' })],
      // Marked on run-1 only.
      objectiveLinks: [{ run_id: 'run-1', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }],
    });
    await pickAthlete('ath-1');
    await openSessions();

    // The same objective under two sessions: addressed in one, not the other.
    // A build that keyed the mark by objective alone would show both.
    const pressed = screen.getAllByRole('button', { name: /Stop drifting to the ropes\./ });
    expect(pressed).toHaveLength(2);
    const states = pressed.map((node) => node.getAttribute('aria-pressed'));
    expect(states.sort()).toEqual(['false', 'true']);
  });

  test('marking one sends the run, the objective AND the block', async () => {
    await renderPage({
      blocks: [blockRow({ block_id: 'blk-9' })],
      linkedSessions: [sessionRow({ run_id: 'run-7' })],
      objectives: [objectiveRow({ objective_id: 'obj-a', block_id: 'blk-9', objective: 'Stop drifting to the ropes.' })],
      objectiveLinks: [],
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Not marked: Stop drifting/ }));
    });

    const write = writes.find((entry) => entry.method === 'POST' && 'objective_id' in entry.body);
    /* The block id travels with every write because the route gates on it: a
       group session serves several children's blocks, and a run-wide write
       would be a write about a child this coach may not have. */
    expect(write?.body).toEqual({
      run_id: 'run-7', objective_id: 'obj-a', block_id: 'blk-9',
    });
  });

  test('unmarking sends all three ids on the query string', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.' })],
      objectiveLinks: [{ run_id: 'run-1', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }],
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Addressed: Stop drifting/ }));
    });

    const removal = writes.find((entry) => entry.method === 'DELETE' && entry.url.includes('objective_id'));
    expect(removal?.url).toContain('run_id=run-1');
    expect(removal?.url).toContain('objective_id=obj-a');
    expect(removal?.url).toContain('block_id=blk-1');
  });

  test('a refused mark shows the server\'s own reason', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [objectiveRow({ objective: 'Stop drifting to the ropes.' })],
      objectiveWriteOk: false,
      objectiveWriteError: 'That objective is not on a block this session supports.',
    });
    await pickAthlete('ath-1');
    await openSessions();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Not marked: Stop drifting/ }));
    });

    expect(screen.getByText('That objective is not on a block this session supports.')).toBeTruthy();
  });

  test('a failed objective read is not rendered as "this block has no objectives"', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectivesOk: false,
    });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.getByText(/objectives could not be read/i)).toBeTruthy();
    // And no control offering to mark something the page could not read.
    expect(screen.queryByText('Objectives this session addressed')).toBeNull();
  });

  test('a block with no objectives shows no marking controls, and says nothing about domains', async () => {
    await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: [],
    });
    await pickAthlete('ath-1');
    await openSessions();

    expect(screen.queryByText('Objectives this session addressed')).toBeNull();
    // Silence, not a finding. A block with no objectives recorded is not a
    // block whose domains were neglected.
    expect(document.body.textContent ?? '').not.toMatch(/no objectives|missing|gap|neglect/i);
  });
});

/*
 * SESSION OUTCOMES (lane OUTCOME-1c, CAP-D-012). The coach states what a
 * session did for each objective it is marked as addressing. Nothing is
 * pre-chosen, counted or summarized; "No outcome recorded" and "Not judged"
 * read differently; a changed mind is a new entry beside the old ones; the
 * objective's status is never moved by an outcome.
 */
describe('session outcomes, recorded by the coach', () => {
  const OBJECTIVES = [
    objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.', status: 'active' }),
    objectiveRow({ objective_id: 'obj-b', domain: 'mental', objective: 'Settle after a clean shot.', status: 'active' }),
  ];
  const ADDRESSED_A = [{ run_id: 'run-1', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }];

  async function openWith(stubs: Stubs) {
    const fetchMock = await renderPage({
      blocks: [blockRow()],
      linkedSessions: [sessionRow({ run_id: 'run-1' })],
      objectives: OBJECTIVES,
      objectiveLinks: ADDRESSED_A,
      ...stubs,
    });
    await pickAthlete('ath-1');
    await openSessions();
    return fetchMock;
  }

  test('only an addressed objective gets an outcome, and with none recorded it says so and pre-chooses nothing', async () => {
    await openWith({ outcomes: [] });

    expect(screen.getByText('No outcome recorded')).toBeTruthy();
    // One form, under the addressed objective only.
    const select = screen.getByLabelText(/^Record the outcome/) as HTMLSelectElement;
    expect(screen.getAllByLabelText(/^Record the outcome/)).toHaveLength(1);
    expect(select.value).toBe('');
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      'Choose an outcome', 'Met', 'Partly met', 'Not met', 'Not judged',
    ]);
    // Nothing to record until a coach picks a word.
    expect((screen.getByRole('button', { name: 'Record outcome' }) as HTMLButtonElement).disabled).toBe(true);
    // #2508 reviewer B: several forms can be on screen, so each label names its objective and session.
    expect(screen.getByLabelText(/^Record the outcome: Stop drifting to the ropes\., Tuesday Technical, /)).toBe(select);
    expect(screen.getByLabelText(/^What was achieved.*: Stop drifting to the ropes\., Tuesday Technical, /)).toBeTruthy();
  });

  test('the newest entry is the outcome, earlier ones stay readable, and "Not judged" is not "No outcome recorded"', async () => {
    await openWith({
      outcomes: [
        outcomeRow({ outcome_id: 'out-2', outcome: 'not_judged', note: '', recorded_at: '2026-09-09T10:00:00.000Z' }),
        outcomeRow({ outcome_id: 'out-1', outcome: 'partly_met', note: 'Held the centre for two rounds of three.' }),
      ],
    });

    expect(screen.queryByText('No outcome recorded')).toBeNull();
    // #2508 reviewer B: which entry is current is pinned, not only that both are on screen.
    const current = screen.getByText('Outcome', { selector: 'p' }).nextElementSibling?.textContent ?? '';
    expect(current).toContain('Not judged');
    expect(current).not.toContain('Held the centre');
    const earlier = screen.getByText('Earlier entries').parentElement?.textContent ?? '';
    expect(earlier).toContain('Partly met');
    expect(earlier).toContain('Held the centre for two rounds of three.');
    expect(earlier).not.toContain('Not judged');
    // By name, never by id.
    expect(screen.getAllByText(/^By Coach Rivera, /).length).toBe(2);
    expect(document.body.textContent ?? '').not.toContain('acct-');
    // A changed mind is a new entry: the form invites one.
    expect(screen.getByLabelText(/^Record a new outcome/)).toBeTruthy();
  });

  test('an outcome belongs to its session: another session addressing the same objective shows its own', async () => {
    await openWith({
      linkedSessions: [sessionRow({ run_id: 'run-1' }), sessionRow({ run_id: 'run-2', delivered_on: '2026-09-15' })],
      objectiveLinks: [...ADDRESSED_A, { run_id: 'run-2', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }],
      outcomes: [outcomeRow({ run_id: 'run-1', outcome: 'met', note: 'Only about run one.' })],
    });

    // Two forms, one per session; one has an outcome and the other says it has none.
    expect(screen.getAllByLabelText(/Record (the|a new) outcome/)).toHaveLength(2);
    expect(screen.getAllByText('Only about run one.')).toHaveLength(1);
    expect(screen.getAllByText('No outcome recorded')).toHaveLength(1);
  });

  test('recording sends the run, the objective, the block, the word and the note, then reads the outcomes back', async () => {
    const fetchMock = await openWith({ outcomes: [] });

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Record the outcome/), { target: { value: 'met' } });
      fireEvent.change(screen.getByLabelText(/What was achieved/), { target: { value: 'Stayed off the ropes all three rounds.' } });
    });
    const readsBefore = fetchMock.mock.calls.filter((call) => String(call[0]).includes('session-objective-outcomes?block_id=')).length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record outcome' }));
    });

    const write = writes.find((entry) => entry.url.includes('session-objective-outcomes'));
    expect(write).toEqual({
      method: 'POST',
      url: expect.stringContaining('/api/pilot/coach/session-objective-outcomes'),
      body: { run_id: 'run-1', objective_id: 'obj-a', block_id: 'blk-1', outcome: 'met', note: 'Stayed off the ropes all three rounds.' },
    });
    const readsAfter = fetchMock.mock.calls.filter((call) => String(call[0]).includes('session-objective-outcomes?block_id=')).length;
    expect(readsAfter).toBe(readsBefore + 1);
    expect(screen.getByText('Outcome recorded.')).toBeTruthy();
  });

  test('"Record outcome" is disabled while a save is in flight, so a second click records nothing', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await openWith({ outcomes: [], holdOutcomeWrite: () => held });

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Record the outcome/), { target: { value: 'not_met' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record outcome' }));
    });
    const button = screen.getByRole('button', { name: 'Recording...' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writes.filter((entry) => entry.url.includes('session-objective-outcomes'))).toHaveLength(1);

    await act(async () => {
      release();
      await held;
    });
    expect(writes.filter((entry) => entry.url.includes('session-objective-outcomes'))).toHaveLength(1);
  });

  test('a refused outcome shows the server\'s own words', async () => {
    await openWith({
      outcomes: [],
      outcomeWriteOk: false,
      outcomeWriteError: 'That session is not a delivered session marked as addressing this objective.',
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Record the outcome/), { target: { value: 'met' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record outcome' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('That session is not a delivered session marked as addressing this objective.');
  });

  test('a failed read says it could not be read, not that nothing is recorded, and offers no form', async () => {
    await openWith({ outcomesOk: false });
    expect(screen.getByText(/outcomes could not be read/i)).toBeTruthy();
    expect(screen.queryByText('No outcome recorded')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record outcome' })).toBeNull();
  });

  test('the objective lists its session outcomes, its status stays the coach\'s, and nothing is counted', async () => {
    await renderPage({
      blocks: [blockRow()],
      // obj-a still in draft although every outcome on it reads "Met" or worse: nothing moves it.
      objectives: [{ ...OBJECTIVES[0], status: 'draft' }, OBJECTIVES[1]],
      outcomes: [
        outcomeRow({ outcome_id: 'out-3', run_id: 'run-2', script_name: 'Plain session', delivered_on: '2026-09-15', outcome: 'met', note: 'Clean all session.' }),
        outcomeRow({ outcome_id: 'out-2', outcome: 'not_met', note: '' }),
        outcomeRow({ outcome_id: 'out-1' }),
      ],
    });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });

    expect(screen.getByText('Session outcomes')).toBeTruthy();
    expect(screen.getByText('Clean all session.')).toBeTruthy();
    expect(screen.getByText(/Plain session/)).toBeTruthy();
    expect(screen.getByText(/Tuesday Technical \(earlier entry\)/)).toBeTruthy();
    // The other objective has none, and says only that.
    expect(screen.getByText('No session outcome recorded.')).toBeTruthy();
    // The status select is the objective's own, unchanged by any outcome, and nothing was written.
    const statuses = (screen.getAllByLabelText(/^Objective status/) as HTMLSelectElement[]).map((select) => select.value);
    expect(statuses).toEqual(['draft', 'active']);
    expect(writes).toEqual([]);
    // Nothing counted, on the page or in the objective's own history.
    const body = document.body.textContent ?? '';
    expect(body).not.toMatch(/\d+\s*of\s*\d+/);
    expect(body).not.toMatch(/\d+\s*%/);
    const history = screen.getByText('Session outcomes').closest('li')?.textContent ?? '';
    expect(history).toContain('Clean all session.');
    expect(history).not.toMatch(/\b(score|scored|tally|average|rate|total|count)\b/i);
    expect(document.querySelectorAll('progress, meter')).toHaveLength(0);
  });

  test('the Objectives panel says a failed outcomes read could not be read, not that none is recorded', async () => {
    await renderPage({ blocks: [blockRow()], objectives: OBJECTIVES, outcomesOk: false });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });
    expect(screen.getAllByText(/session outcomes could not be read/i)).toHaveLength(2);
    expect(screen.queryByText('No session outcome recorded.')).toBeNull();
  });

  test('marking another objective reads the outcomes again and keeps a draft the coach had not recorded', async () => {
    // #2508 reviewer B: the toggle reloads the objectives, which re-renders every form.
    const fetchMock = await openWith({ outcomes: [] });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Record the outcome/), { target: { value: 'partly_met' } });
      fireEvent.change(screen.getByLabelText(/^What was achieved/), { target: { value: 'Half the rounds, then tired.' } });
    });
    const reads = () => fetchMock.mock.calls.filter((call) => String(call[0]).includes('session-objective-outcomes?block_id=')).length;
    const before = reads();
    // Hold the objectives read-back open, so the page renders it "loading" as a real network does.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET' && String(input).includes('session-objective-links?block_id=')) await held;
      return fetchMock(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Not marked: Settle after a clean shot\./ }));
    });
    expect(screen.queryByLabelText(/^Record the outcome/)).toBeNull();
    await act(async () => {
      release();
      await held;
    });
    expect(writes.filter((entry) => entry.url.includes('session-objective-links'))).toHaveLength(1);
    expect(reads()).toBeGreaterThan(before);
    expect((screen.getByLabelText(/^Record the outcome/) as HTMLSelectElement).value).toBe('partly_met');
    expect((screen.getByLabelText(/^What was achieved/) as HTMLTextAreaElement).value).toBe('Half the rounds, then tired.');
  });

  test('while an outcome is saving, no objective can be marked or unmarked', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await openWith({ outcomes: [], holdOutcomeWrite: () => held });
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Record the outcome/), { target: { value: 'met' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record outcome' }));
    });
    const toggles = screen.getAllByRole('button', { pressed: true }).concat(screen.getAllByRole('button', { pressed: false }));
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) expect((toggle as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Addressed: Stop drifting/ }));
    });
    expect(writes.filter((entry) => entry.url.includes('session-objective-links'))).toHaveLength(0);

    await act(async () => {
      release();
      await held;
    });
    for (const toggle of screen.getAllByRole('button', { name: /^(Addressed|Not marked): / })) {
      expect((toggle as HTMLButtonElement).disabled).toBe(false);
    }
  });

  test('switching athlete never shows the previous athlete\'s outcomes, even on a session both blocks share', async () => {
    // #2508 reviewer A: the per-athlete isolation, pinned. Each athlete has one block; one group
    // session (run-1) worked both, and only Rosa's block has an outcome recorded on it.
    const base = installFetch({ linkedSessions: [sessionRow({ run_id: 'run-1' })], objectiveLinks: ADDRESSED_A, objectives: OBJECTIVES });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url.pathname.endsWith('/api/pilot/coach/development-blocks') && url.searchParams.get('athlete_id')) {
        const athlete = url.searchParams.get('athlete_id');
        return { ok: true, status: 200, json: async () => ({ ok: true, blocks: [blockRow({ block_id: `blk-${athlete}`, athlete_id: athlete })] }) } as Response;
      }
      if (method === 'GET' && url.pathname.endsWith('/api/pilot/coach/session-objective-outcomes')) {
        const blockId = url.searchParams.get('block_id');
        const outcomes = blockId === 'blk-ath-1' ? [outcomeRow({ block_id: 'blk-ath-1', note: 'About Rosa only.' })] : [];
        return { ok: true, status: 200, json: async () => ({ ok: true, outcomes }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachDevelopmentBlocksPage />);
    });

    await pickAthlete('ath-1');
    await openSessions();
    expect(screen.getByText('About Rosa only.')).toBeTruthy();

    await pickAthlete('ath-2');
    await openSessions();
    expect(screen.queryByText('About Rosa only.')).toBeNull();
    expect(screen.getByText('No outcome recorded')).toBeTruthy();
  });

  test('outcomes are read for the opened block only, and not before a coach asks', async () => {
    const fetchMock = await renderPage({ blocks: [blockRow({ block_id: 'blk-1' }), blockRow({ block_id: 'blk-2' })] });
    await pickAthlete('ath-1');
    const outcomeReads = () => fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('session-objective-outcomes'));
    expect(outcomeReads()).toEqual([]);

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Sessions' })[0]);
    });
    expect(outcomeReads()).toHaveLength(1);
    expect(outcomeReads()[0]).toContain('block_id=blk-1');
  });
});

/*
 * PLAN VERSUS WHAT WAS ACTUALLY RECORDED.
 *
 * The slice the two panels above deliberately stopped short of, and the one
 * place in this lane where a number could plausibly be assembled: a plan and a
 * record of activity are on screen together for the first time. Four
 * properties are worth asserting here and the rest belongs to the route and to
 * Postgres:
 *
 *   1. counts are of RECORDS and never of a plan. "3 recorded" is a fact about
 *      the database; "3 of 12 delivered" would be a fact about a coach, and
 *      there is no denominator anywhere that could honestly produce one.
 *   2. a zero renders as a zero and never as a finding. Nothing recorded means
 *      nobody wrote anything down.
 *   3. a failed read renders as a failure. This is the surface where that
 *      matters most: six silent zeroes are indistinguishable from an athlete
 *      with nothing logged.
 *   4. the judgement is the coach's. No state is pre-selected from the counts,
 *      nothing is drafted for them, and reviews accumulate rather than being
 *      edited.
 */
describe('plan versus what was recorded', () => {
  test('each source is a count of records, with no figure derived from them', async () => {
    await renderPage({
      blocks: [blockRow()],
      evidence: [
        evidenceRow({ key: 'sessions', label: 'Sessions linked to this block', recorded: 3 }),
        evidenceRow({ key: 'training_attempts', recorded: 12 }),
      ],
    });
    await pickAthlete('ath-1');
    await openReview();

    expect(screen.getByText('Sessions linked to this block: 3 recorded')).toBeTruthy();
    expect(screen.getByText('Training attempts recorded: 12 recorded')).toBeTruthy();

    const body = document.body.textContent ?? '';
    /* The two shapes this refuses, and the reason each is refused. "3 of 12"
       needs a denominator nothing here has; a percentage would be a machine's
       verdict on a coach's work with a child, believed precisely because it
       looked measured. */
    expect(body).not.toMatch(/\d+\s*of\s*\d+/);
    expect(body).not.toMatch(/\d+\s*%/);
    expect(body).not.toMatch(/on track|behind schedule|compliance/i);
    /* And the positive half, which is the one that would silently rot: every
       number this panel shows carries the word saying what it is a count OF.
       A bare "3" beside "Sessions linked to this block" reads as three
       sessions' worth of a plan; "3 recorded" reads as three rows. */
    for (const count of ['3 recorded', '12 recorded']) {
      expect(body).toContain(count);
    }
    expect(document.querySelectorAll('progress')).toHaveLength(0);
    expect(document.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
  });

  test('what this window was meant to contain is shown apart from what it did', async () => {
    await renderPage({
      blocks: [blockRow()],
      evidence: [
        evidenceRow({ key: 'assessments', label: 'Assessments administered', recorded: 2, openInWindow: 3 }),
        evidenceRow({ key: 'sessions', label: 'Sessions linked to this block', recorded: 1, openInWindow: 0 }),
      ],
    });
    await pickAthlete('ath-1');
    await openReview();

    /* An assessment due inside this window and never administered is not
       evidence the plan was carried out, so counting it would claim a test
       happened; dropping it would hide three records a coach is looking for.
       Two counts, said separately.

       The sentence used to read "3 more on record with no date, which this
       window cannot place". Both halves were wrong -- these rows carry a
       due_on, and the window places them by it -- so the old wording is
       asserted ABSENT as well as the new one present. */
    expect(screen.getByText('Assessments administered: 2 recorded')).toBeTruthy();
    expect(screen.getByText(/3 due or planned in this window/i)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/no date/i);
    expect(document.body.textContent ?? '').not.toMatch(/cannot place/i);
    // And a source with none says nothing, rather than "0 due or planned".
    expect(document.body.textContent ?? '').not.toMatch(/0 due or planned/);
  });

  test('a zero is shown as a zero, with the reading it does NOT support said out loud', async () => {
    await renderPage({
      blocks: [blockRow()],
      evidence: [evidenceRow({ key: 'activity_log', label: 'Activity entries recorded', recorded: 0 })],
    });
    await pickAthlete('ath-1');
    await openReview();

    // The source is still on screen saying zero. Dropping empty sources would
    // turn "nobody recorded anything" into a source that does not exist.
    expect(screen.getByText('Activity entries recorded: 0 recorded')).toBeTruthy();
    /* The zero is stated AND the reading it does not support is stated with
       it. The denial has to be on screen rather than in a comment: a coach
       looking at a column of zeroes will draw a conclusion, and the only
       place to stop the wrong one is next to the zeroes. */
    expect(screen.getByText(/nobody wrote anything down/i)).toBeTruthy();
    expect(screen.getByText(/not a statement that the athlete did not train/i)).toBeTruthy();
    // And no word that would turn the zero into a finding on its own.
    expect(document.body.textContent ?? '').not.toMatch(/\bgap\b|\bmissing\b|\bneglect/i);
  });

  test('a failed read is not rendered as an athlete who recorded nothing', async () => {
    await renderPage({ blocks: [blockRow()], reviewReadOk: false });
    await pickAthlete('ath-1');
    await openReview();

    /* THE HONESTY RULE at the surface where breaking it looks most like
       insight: six zeroes from a failed read and six zeroes from an empty
       record are the same picture, and only one of them is true. */
    expect(screen.getByText(/record for this block could not be read/i)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/0 recorded/);
  });

  test('the form opens undecided and nothing pre-selects a state from the counts', async () => {
    await renderPage({
      blocks: [blockRow()],
      evidence: [evidenceRow({ key: 'sessions', label: 'Sessions linked to this block', recorded: 0 })],
    });
    await pickAthlete('ath-1');
    await openReview();

    /* Zero sessions recorded and the state still reads 'unknown'. A page that
       read the counts and chose 'not_delivered' would be the machine making
       the judgement the order reserves for a human -- and it would be wrong
       whenever the real cause was that nobody filled the log in. */
    const select = screen.getByLabelText('How did it go') as HTMLSelectElement;
    expect(select.value).toBe('unknown');
    // And no drafted words anywhere in the fields the coach must write.
    for (const label of ['What departed from the plan', 'Why', 'What worked', 'What did not', 'What you will adjust']) {
      expect((screen.getByLabelText(label) as HTMLTextAreaElement).value).toBe('');
    }
  });

  test('the coach\'s chosen state and words are what gets sent', async () => {
    await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');
    await openReview();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('How did it go'), {
        target: { value: 'delivered_with_deviations' },
      });
      fireEvent.change(screen.getByLabelText('What departed from the plan'), {
        target: { value: 'Two weeks lost to a hall closure.' },
      });
      fireEvent.change(screen.getByLabelText('What you will adjust'), {
        target: { value: 'Move the southpaw work forward.' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    });

    const write = writes.find((entry) => entry.url.includes('block-review'));
    expect(write?.body).toMatchObject({
      block_id: 'blk-1',
      adherence_state: 'delivered_with_deviations',
      deviations: 'Two weeks lost to a hall closure.',
      next_adjustment: 'Move the southpaw work forward.',
    });
    expect(screen.getByText('Review recorded.')).toBeTruthy();
  });

  test('the server\'s own refusal is what the coach reads', async () => {
    await renderPage({
      blocks: [blockRow()],
      reviewWriteOk: false,
      reviewWriteError: 'Recording "delivered with deviations" means saying what the deviations were.',
    });
    await pickAthlete('ath-1');
    await openReview();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('How did it go'), {
        target: { value: 'delivered_with_deviations' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    });

    // The reason, not "something went wrong" -- a coach who cannot see which
    // rule they broke cannot fix it.
    expect(screen.getByText(/means saying what the deviations were/i)).toBeTruthy();
  });

  test('every review is shown, not just the latest, and none of them is edited', async () => {
    await renderPage({
      blocks: [blockRow()],
      reviews: [
        reviewRow({
          review_id: 'rev-2',
          adherence_state: 'delivered_with_deviations',
          deviations: 'Two weeks lost to a hall closure.',
          created_at: '2026-10-14T00:00:00.000Z',
        }),
        reviewRow({
          review_id: 'rev-1',
          adherence_state: 'under_delivered',
          reason: 'Hall closed.',
          created_at: '2026-09-20T00:00:00.000Z',
        }),
      ],
    });
    await pickAthlete('ath-1');
    await openReview();

    /* Both readings, in the coach's chosen words. An earlier review saying the
       block was off track and a later one saying it recovered are both true,
       and showing only the second erases the more useful half. */
    /* getAllByText, because the picker's options carry the same five words --
       deliberately: the vocabulary a coach chooses from and the vocabulary a
       recorded review reads back in are ONE vocabulary, and a second spelling
       for the review card would be a second answer to one question. What this
       asserts is that each state is also rendered as a recorded review, not
       only as an option nobody has picked. */
    const recorded = (label: string) => screen.getAllByText(label)
      .some((element) => element.tagName === 'P');
    expect(recorded('Delivered with deviations')).toBe(true);
    expect(recorded('Under-delivered')).toBe(true);
    expect(screen.getByText('Deviations: Two weeks lost to a hall closure.')).toBeTruthy();
    expect(screen.getByText('Reason: Hall closed.')).toBeTruthy();

    // No edit path: a judgement recorded at the time is a fact about that time.
    expect(screen.queryByRole('button', { name: /edit review/i })).toBeNull();
    expect(screen.getByText(/Reviews are not edited/i)).toBeTruthy();
  });

  test('a review carries who made it, by name, because that is the point of the record', async () => {
    await renderPage({
      blocks: [blockRow()],
      reviews: [reviewRow({ reviewed_by_account_id: 'acct-coach-b', reviewed_by_name: 'Coach Okafor' })],
    });
    await pickAthlete('ath-1');
    await openReview();

    expect(screen.getByText(/Reviewed by Coach Okafor/)).toBeTruthy();
    // OD-2026-10-06-025: the account id is never printed.
    expect(document.body.textContent ?? '').not.toContain('acct-coach-b');
  });

  test('a review whose name did not resolve reads as the floor phrase, not the id', async () => {
    await renderPage({
      blocks: [blockRow()],
      reviews: [reviewRow({ reviewed_by_account_id: 'acct-coach-b' })],
    });
    await pickAthlete('ath-1');
    await openReview();

    expect(screen.getByText(/Reviewed by Your coach/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('acct-coach-b');
  });

  test('nothing on this page consults SHADOW or offers a generated reading', async () => {
    const fetchMock = await renderPage({
      blocks: [blockRow()],
      evidence: [evidenceRow({ key: 'sessions', label: 'Sessions linked to this block', recorded: 4 })],
    });
    await pickAthlete('ath-1');
    await openReview();

    /* The order permits a SHADOW summary and does not require one: "SHADOW may
       summarize evidence, but must not silently become the final evaluator."
       An automated reading of a child's training record needs its own evidence
       and safety contract rather than arriving as a side effect of a review
       panel, so nothing here asks for one. */
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toMatch(/shadow/i);
    }
    expect(document.body.textContent ?? '').not.toMatch(/suggest|recommend|SHADOW|AI |generated/i);
  });
});

/*
 * A DOZEN BLOCKS MUST NOT MEAN A DOZEN EXTRA READS.
 *
 * The objectives panel has always loaded on open, and its test says why in
 * exactly those words. The sessions, objective-mark and plan-vs-actual panels
 * did not: all three fired for every block on every roster load, so a coach
 * with a dozen blocks issued thirty-six requests -- each a separate
 * authorization decision at its route -- for panels they had not asked to see.
 *
 * This is the test that holds the page to one interaction model.
 */
describe('nothing about a block is read until a coach asks for it', () => {
  const threeBlocks = [
    blockRow({ block_id: 'blk-1' }),
    blockRow({ block_id: 'blk-2' }),
    blockRow({ block_id: 'blk-3' }),
  ];

  test('choosing an athlete reads the blocks and nothing per block', async () => {
    const fetchMock = await renderPage({ blocks: threeBlocks });
    await pickAthlete('ath-1');

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    for (const perBlock of ['session-block-links?block_id=', 'session-objective-links?block_id=',
                            'block-review?block_id=', 'development-block-objectives?block_id=']) {
      expect([perBlock, urls.some((url) => url.includes(perBlock))]).toEqual([perBlock, false]);
    }
  });

  test('opening one block\'s sessions reads that block only', async () => {
    const fetchMock = await renderPage({ blocks: threeBlocks });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Sessions' })[0]);
    });

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    const asked = urls.filter((url) => url.includes('session-block-links?block_id='));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('block_id=blk-1');
    // The other two blocks were not read.
    expect(urls.some((url) => url.includes('block_id=blk-2'))).toBe(false);
    expect(urls.some((url) => url.includes('block_id=blk-3'))).toBe(false);
  });

  test('opening the plan-vs-actual panel reads the review, and only on request', async () => {
    const fetchMock = await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');
    expect(fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('block-review'))).toBe(false);

    await openReview();

    expect(fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('block-review'))).toBe(true);
  });
});

describe('starting a block from a template (owner decision 2026-10-04)', () => {
  test('an adult gets the picker; choosing fills title and emphasis and shows the evidence', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Start from a template (optional)'), { target: { value: 'power' } });
    });

    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Power block');
    expect((screen.getByLabelText('Training emphasis') as HTMLTextAreaElement).value).toContain('[AI-H]');
    expect(screen.getByText(/under 300 ms/)).toBeTruthy();
    expect(screen.queryByLabelText(/Show block templates for this athlete/)).toBeNull();
  });

  test('what is saved is what the coach left in the boxes, with nothing about the template', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Start from a template (optional)'), { target: { value: 'power' } });
    });
    fireEvent.change(screen.getByLabelText('Training emphasis'), { target: { value: 'My own edit.' } });
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: '2026-10-13' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });

    expect(writes[0].body).toEqual({
      athlete_id: 'ath-1',
      title: 'Power block',
      training_emphasis: 'My own edit.',
      starts_on: '2026-09-01',
      ends_on: '2026-10-13',
      status: 'draft',
    });
  });

  test('a minor gets no picker until the coach ticks the opt-in, and it is asked for, not stored', async () => {
    const fetchMock = await renderPage({ blocks: [], templatesAdult: false });
    await pickAthlete('ath-1');

    expect(screen.queryByLabelText('Start from a template (optional)')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByLabelText(/Show block templates for this athlete/));
    });

    expect(screen.getByLabelText('Start from a template (optional)')).toBeTruthy();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('development-block-templates') && url.includes('minor_opt_in=1'))).toBe(true);
    expect(writes).toHaveLength(0);
  });

  test('the opt-in does not carry over to another athlete', async () => {
    await renderPage({ blocks: [], templatesAdult: false });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByLabelText(/Show block templates for this athlete/));
    });
    await pickAthlete('ath-2');

    expect(screen.queryByLabelText('Start from a template (optional)')).toBeNull();
    expect((screen.getByLabelText(/Show block templates for this athlete/) as HTMLInputElement).checked).toBe(false);
  });
});

describe('template state does not leak between athletes', () => {
  test('the opt-in is dropped on A -> B -> A', async () => {
    const fetchMock = await renderPage({ blocks: [], templatesAdult: false });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByLabelText(/Show block templates for this athlete/));
    });
    await pickAthlete('ath-2');
    fetchMock.mockClear();
    await pickAthlete('ath-1');

    expect((screen.getByLabelText(/Show block templates for this athlete/) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByLabelText('Start from a template (optional)')).toBeNull();
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('minor_opt_in=1'))).toBe(false);
  });

  test('template text applied for one athlete is cleared when the athlete changes', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Start from a template (optional)'), { target: { value: 'power' } });
    });
    await pickAthlete('ath-2');

    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Training emphasis') as HTMLTextAreaElement).value).toBe('');
  });

  test('template text is cleared on an athlete change even after "No template" was chosen', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Start from a template (optional)'), { target: { value: 'power' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Start from a template (optional)'), { target: { value: '' } });
    });
    await pickAthlete('ath-2');

    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Training emphasis') as HTMLTextAreaElement).value).toBe('');
  });

  // Was "typed text with no template is kept across an athlete change, as
  // before": that carry is the bug WRONGREC-1 fixes (18G-F1 = 4C-F1; Jason,
  // OD-2026-10-01-002 section 5, "we need to fix this"). Hand-typed text for one
  // athlete is now emptied on a switch, the same as template text.
  test('typed text with no template is emptied by an athlete change too (WRONGREC-1)', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } });
    await pickAthlete('ath-2');

    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
  });

  test('templates from the previous read are not pickable while the next read is in flight', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    expect(screen.getByLabelText('Start from a template (optional)')).toBeTruthy();

    let release: (value: Response) => void = () => undefined;
    const original = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('development-block-templates')) {
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      return (original as jest.Mock)(input, init);
    }) as unknown as typeof fetch;
    await pickAthlete('ath-2');

    expect(screen.queryByLabelText('Start from a template (optional)')).toBeNull();
    await act(async () => {
      release({ ok: true, status: 200, json: async () => ({ athlete_is_adult: false, templates: [] }) } as Response);
    });
  });
});


/* ROUTE-1 (CAP-C-006, docs/current/ROUTE1_PLAN.md): proposed route changes on
   an ACTIVE block. Applying one sends exactly the existing edit request -- no
   athlete id, no organization id -- and Dismiss writes nothing. */
describe('proposed route changes (ROUTE-1)', () => {
  function plannedTarget(date: string, status = 'planned') {
    return { kind: 'competition', id: 'cmp-1', name: 'Winter Open', date, location: '', sanctioning_body: null, status };
  }

  function gapRow(overrides: Record<string, unknown> = {}) {
    return {
      gap_id: 'gap-1',
      athlete_id: 'ath-1',
      gap_type: 'technique',
      gap_description: 'Drops the right hand after the jab.',
      severity: 'medium',
      status: 'identified',
      created_at: '2026-09-10T16:00:00.000Z',
      ...overrides,
    };
  }

  const activeBlock = (overrides: Record<string, unknown> = {}) => blockRow({ status: 'active', ...overrides });
  const panel = () => screen.queryByRole('region', { name: /^Proposed route changes/ });

  test('extend to the event: Apply sends only the block id and the new end date', async () => {
    await renderPage({ blocks: [activeBlock({ target: plannedTarget('2026-10-20') })] });
    await pickAthlete('ath-1');

    expect(panel()).toBeTruthy();
    expect(screen.getByText(/Extend to the event/)).toBeTruthy();
    expect(screen.getByText(/preparing for Winter Open/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });

    expect(writes).toEqual([{
      method: 'PATCH',
      url: expect.stringContaining('/api/pilot/coach/development-blocks'),
      body: { block_id: 'blk-1', ends_on: '2026-10-20' },
    }]);
  });

  test('a cancelled target proposes nothing, and a draft block reads no gaps at all', async () => {
    const fetchMock = await renderPage({
      blocks: [
        activeBlock({ target: plannedTarget('2026-10-20', 'cancelled') }),
        blockRow({ block_id: 'blk-2', status: 'draft', target: plannedTarget('2026-10-20') }),
      ],
    });
    await pickAthlete('ath-1');

    expect(panel()).toBeNull();
    const gapReads = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/progression/gaps'));
    expect(gapReads).toHaveLength(1);
    const objectiveReads = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('development-block-objectives?block_id='));
    expect(objectiveReads).toEqual([expect.stringMatching(/block_id=blk-1$/)]);
  });

  test('no active block: no gaps read and no objectives read', async () => {
    const fetchMock = await renderPage({ blocks: [blockRow({ target: plannedTarget('2026-10-20') })] });
    await pickAthlete('ath-1');

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/progression/gaps'))).toBe(false);
    expect(urls.some((url) => url.includes('development-block-objectives?block_id='))).toBe(false);
    expect(panel()).toBeNull();
  });

  test('add an objective for a gap: the coach picks the domain, and it is saved as a draft', async () => {
    await renderPage({ blocks: [activeBlock()], gaps: [gapRow()], objectives: [] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/Add an objective for a confirmed gap/)).toBeTruthy();
    const apply = screen.getByRole('button', { name: 'Apply: add draft objective' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    const text = screen.getByLabelText('Objective, saved as a draft') as HTMLTextAreaElement;
    expect(text.value).toBe('Drops the right hand after the jab.');

    const domain = screen.getByLabelText('Domain for this objective') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(domain, { target: { value: 'technical' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: add draft objective' }));
    });

    expect(writes).toEqual([{
      method: 'POST',
      url: expect.stringContaining('/api/pilot/coach/development-block-objectives'),
      body: {
        block_id: 'blk-1',
        domain: 'technical',
        objective: 'Drops the right hand after the jab.',
        status: 'draft',
      },
    }]);
  });

  test('an endurance or recovery gap starts with blank objective text (load-ratio wording)', async () => {
    await renderPage({
      blocks: [activeBlock()],
      gaps: [gapRow({ gap_type: 'endurance', gap_description: 'Training load jumped: 2400 ... (2.4x, ...)' })],
      objectives: [],
    });
    await pickAthlete('ath-1');

    expect((screen.getByLabelText('Objective, saved as a draft') as HTMLTextAreaElement).value).toBe('');
  });

  test('an objective written after the gap silences it', async () => {
    await renderPage({
      blocks: [activeBlock()],
      gaps: [gapRow()],
      objectives: [objectiveRow({ created_at: '2026-09-11T00:00:00.000Z' })],
    });
    await pickAthlete('ath-1');

    expect(panel()).toBeNull();
  });

  test('Dismiss hides the proposal for this visit and writes nothing', async () => {
    await renderPage({ blocks: [activeBlock({ target: plannedTarget('2026-10-01') })] });
    await pickAthlete('ath-1');

    expect(screen.getByText(/End on the event day/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    });

    expect(screen.queryByText(/End on the event day/)).toBeNull();
    expect(writes).toEqual([]);
  });

  test('a failed gaps read says so, proposes nothing from gaps, and still shows the date rules', async () => {
    await renderPage({
      blocks: [activeBlock({ target: plannedTarget('2026-10-20') })],
      gapsOk: false,
      gaps: [gapRow()],
      objectives: [],
    });
    await pickAthlete('ath-1');

    expect(screen.getByText(/Proposals unavailable/)).toBeTruthy();
    expect(screen.queryByText(/Add an objective for a confirmed gap/)).toBeNull();
    expect(screen.getByText(/Extend to the event/)).toBeTruthy();
  });

  test('a failed objectives read also says so and proposes nothing from gaps', async () => {
    await renderPage({ blocks: [activeBlock()], gaps: [gapRow()], objectivesOk: false });
    await pickAthlete('ath-1');

    expect(screen.getByText(/Proposals unavailable/)).toBeTruthy();
    expect(screen.queryByText(/Add an objective for a confirmed gap/)).toBeNull();
  });

  test('once applied, the re-read blocks no longer hold the rule and the proposal goes', async () => {
    const stubs: Stubs = { blocks: [activeBlock({ target: plannedTarget('2026-10-20') })] };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    stubs.blocks = [activeBlock({ ends_on: '2026-10-20', target: plannedTarget('2026-10-20') })];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });

    expect(screen.queryByText(/Extend to the event/)).toBeNull();
  });

  test('an objective added through the ordinary form quiets the gap proposal', async () => {
    const stubs: Stubs = { blocks: [activeBlock()], gaps: [gapRow()], objectives: [] };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    expect(screen.getByText(/Add an objective for a confirmed gap/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Objectives' }));
    });
    fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'technical' } });
    fireEvent.change(screen.getByLabelText('What this is trying to move'), { target: { value: 'Hands home.' } });
    stubs.objectives = [objectiveRow({ created_at: '2026-09-12T00:00:00.000Z' })];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add objective' }));
    });

    expect(screen.queryByText(/Add an objective for a confirmed gap/)).toBeNull();
  });

  test('a blank objective cannot be applied: endurance text must be written first', async () => {
    await renderPage({ blocks: [activeBlock()], gaps: [gapRow({ gap_type: 'recovery' })], objectives: [] });
    await pickAthlete('ath-1');
    const apply = () => screen.getByRole('button', { name: 'Apply: add draft objective' }) as HTMLButtonElement;

    fireEvent.change(screen.getByLabelText('Domain for this objective'), { target: { value: 'recovery_load' } });
    expect(apply().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Objective, saved as a draft'), { target: { value: 'Sleep 9 hours.' } });
    expect(apply().disabled).toBe(false);
  });

  test('switching athletes mid-apply: nothing is said under the new athlete and their list is not stuck', async () => {
    let release: () => void = () => undefined;
    await renderPage({
      blocks: [activeBlock({ target: plannedTarget('2026-10-20') })],
      holdWrite: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });
    await pickAthlete('ath-2');
    await act(async () => {
      release();
    });

    expect(screen.queryByText(/Block now ends/)).toBeNull();
    expect(screen.queryByText('Loading plans...')).toBeNull();
  });

  test('ROUTE-1b: a date Apply while the edit form is open: Save does not undo it, also when another end date was typed before', async () => {
    await renderPage({ blocks: [activeBlock({ target: plannedTarget('2026-10-20') })] });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    fireEvent.change(screen.getByLabelText('Title', { selector: '#edit-title-blk-1' }), {
      target: { value: 'Typed before the proposal' },
    });
    fireEvent.change(document.getElementById('edit-end-blk-1')!, { target: { value: '2026-12-01' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    expect(writes.map((write) => write.body)).toEqual([
      { block_id: 'blk-1', ends_on: '2026-10-20' },
      // No end date at all: the one just applied stands, and so would a later one of another coach.
      { block_id: 'blk-1', title: 'Typed before the proposal' },
    ]);
  });

  test('ROUTE-1b: while an Apply saves and re-reads, no edit form can be opened or saved', async () => {
    let release: () => void = () => undefined;
    await renderPage({
      blocks: [
        activeBlock({ target: plannedTarget('2026-10-20') }),
        blockRow({ block_id: 'blk-2', title: 'Spring block', ends_on: '2026-11-30' }),
      ],
      holdWrite: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit block' })[0]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });

    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    for (const button of screen.getAllByRole('button', { name: 'Edit block' })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    await act(async () => {
      release();
    });
    for (const button of screen.getAllByRole('button', { name: 'Edit block' })) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
  });

  test('a refused apply shows the server words and keeps the proposal', async () => {
    await renderPage({
      blocks: [activeBlock({ target: plannedTarget('2026-10-20') })],
      writeOk: false,
      writeError: 'You cannot reach this athlete.',
    });
    await pickAthlete('ath-1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply: change end date' }));
    });

    expect(screen.getByText('You cannot reach this athlete.')).toBeTruthy();
    expect(screen.getByText(/Extend to the event/)).toBeTruthy();
  });
});

// WRONGREC-1 (18G-F1 = 4C-F1): a block typed by hand for one athlete is never
// saved as the next one's, and a late answer for the athlete before is not
// shown as the next one's.
describe('WRONGREC-1 PR b a block typed for one athlete stays with that athlete', () => {
  function typeBlock() {
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Typed for Rosa' } });
    fireEvent.change(screen.getByLabelText('Training emphasis'), { target: { value: 'Rosa only.' } });
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: '2026-10-13' } });
    fireEvent.change(screen.getByLabelText('Status', { selector: '#blockStatus' }), { target: { value: 'active' } });
  }
  const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

  test('WRONGREC-1 PR b a hand-typed block is emptied when the coach moves to another athlete', async () => {
    await renderPage({ blocks: [] });
    await pickAthlete('ath-1');
    typeBlock();
    await pickAthlete('ath-2');

    expect(value('Title')).toBe('');
    expect(value('Training emphasis')).toBe('');
    expect(value('Starts on')).toBe('');
    expect(value('Ends on')).toBe('');
    expect((screen.getByLabelText('Status', { selector: '#blockStatus' }) as HTMLSelectElement).value).toBe('draft');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'For Marcus' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });
    expect(writes[0].body).toEqual({
      athlete_id: 'ath-2', title: 'For Marcus', training_emphasis: '', starts_on: '', ends_on: '', status: 'draft',
    });
  });

  test('WRONGREC-1 PR b a save that lands after the coach moved on is not shown under the next athlete', async () => {
    let release: (() => void) | undefined;
    await renderPage({ blocks: [], holdWrite: () => new Promise<void>((resolve) => { release = resolve; }) });
    await pickAthlete('ath-1');
    typeBlock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });
    await pickAthlete('ath-2');
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Started for Marcus' } });
    await act(async () => { release?.(); });

    expect(writes[0].body).toMatchObject({ athlete_id: 'ath-1', title: 'Typed for Rosa' });
    expect(screen.queryByText('Block saved.')).toBeNull();
    expect(value('Title')).toBe('Started for Marcus');
  });

  test('WRONGREC-1 PR b a refusal that lands after the coach moved on says so in the ruled words', async () => {
    let release: (() => void) | undefined;
    await renderPage({
      blocks: [],
      writeOk: false,
      writeError: 'A development block cannot end before it begins.',
      holdWrite: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await pickAthlete('ath-1');
    typeBlock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });
    await pickAthlete('ath-2');
    await act(async () => { release?.(); });

    expect(screen.getByText(
      'Something you submitted for the athlete you were on before did not go through. Go back to them and check.',
    )).toBeTruthy();
    expect(screen.queryByText('A development block cannot end before it begins.')).toBeNull();
  });

  test('WRONGREC-1 PR b the athlete cannot be changed while an edit to their block is out', async () => {
    let release: (() => void) | undefined;
    await renderPage({
      blocks: [blockRow()],
      holdWrite: () => new Promise<void>((resolve) => { release = resolve; }),
    });
    await pickAthlete('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    const picker = screen.getByLabelText('Which athlete') as HTMLSelectElement;
    expect(picker.disabled).toBe(true);

    await act(async () => { release?.(); });
    expect(picker.disabled).toBe(false);
    expect(picker.value).toBe('ath-1');
  });

  test('WRONGREC-1 PR b text typed while a save is out stays after it lands', async () => {
    let release: (() => void) | undefined;
    await renderPage({ blocks: [], holdWrite: () => new Promise<void>((resolve) => { release = resolve; }) });
    await pickAthlete('ath-1');
    typeBlock();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Next block for Rosa' } });
    await act(async () => { release?.(); });

    expect(screen.getByText('Block saved.')).toBeTruthy();
    expect(value('Title')).toBe('Next block for Rosa');
  });
});

describe('a save whose reply is lost (21B-F3)', () => {
  const NEW_BLOCK = {
    block_id: 'blk-new', title: 'Spring block', starts_on: '2026-09-01', ends_on: '2026-10-13',
  };

  async function fillBlock() {
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: NEW_BLOCK.title } });
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: NEW_BLOCK.starts_on } });
    fireEvent.change(screen.getByLabelText('Ends on'), { target: { value: NEW_BLOCK.ends_on } });
  }
  const save = () => act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Save plan|Saving/ }));
  });
  const posts = () => writes.filter((write) => write.method === 'POST');

  test('the block is there: it says so, shows it and clears the form', async () => {
    const stubs: Stubs = {
      blocks: [], loseReply: true,
      onWrite: () => { stubs.blocks = [blockRow(NEW_BLOCK)]; },
    };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await fillBlock();
    await save();

    expect(screen.getByText('The reply was lost, but the block was saved. It is in the list below.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
    expect(posts()).toHaveLength(1);
  });

  test('the block is not there: it says so and keeps the form', async () => {
    await renderPage({ blocks: [], loseReply: true });
    await pickAthlete('ath-1');
    await fillBlock();
    await save();

    expect(screen.getByText('The reply was lost and the block is not in the list. You can save it again.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(NEW_BLOCK.title);
  });

  test('an identical block that was already there is not mistaken for the new one', async () => {
    await renderPage({ blocks: [blockRow(NEW_BLOCK)], loseReply: true });
    await pickAthlete('ath-1');
    await fillBlock();
    await save();

    expect(screen.getByText(/is not in the list/)).toBeTruthy();
  });

  test('the re-read fails: nothing is claimed, and a second tap checks instead of writing a second block', async () => {
    const stubs: Stubs = {
      blocks: [], loseReply: true, readsFailAfterWrite: true,
      onWrite: () => { stubs.blocks = [blockRow(NEW_BLOCK)]; },
    };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await fillBlock();
    await save();

    expect(screen.getByText('The reply was lost and the list could not be re-read. Check the list before saving again.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);

    // The server comes back; the next tap looks and does not send.
    stubs.readsFailAfterWrite = false;
    await save();
    expect(posts()).toHaveLength(1);
    expect(screen.getByText('The reply was lost, but the block was saved. It is in the list below.')).toBeTruthy();
  });

  test('no list loaded before the send: a successful re-read releases the hold, so Save is not stuck', async () => {
    const stubs: Stubs = { blocks: [], blocksOk: false, loseReply: true, onWrite: () => { stubs.blocksOk = true; } };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await fillBlock();
    await save();
    expect(screen.getByText(/cannot say whether this block is new/)).toBeTruthy();

    await save();
    expect(posts()).toHaveLength(2);
  });

  test('a title typed with trailing spaces is still found, because the server stores it trimmed', async () => {
    const stubs: Stubs = {
      blocks: [], loseReply: true,
      onWrite: () => { stubs.blocks = [blockRow(NEW_BLOCK)]; },
    };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await fillBlock();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: `${NEW_BLOCK.title}  ` } });
    await save();

    expect(screen.getByText('The reply was lost, but the block was saved. It is in the list below.')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  test('a lost objective save is re-read and reported', async () => {
    const stubs: Stubs = {
      blocks: [blockRow()], objectives: [], loseReply: true,
      onWrite: () => { stubs.objectives = [objectiveRow({ objective_id: 'obj-new', domain: 'conditioning', objective: 'Three hard rounds.' })]; },
    };
    await renderPage(stubs);
    await pickAthlete('ath-1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Objectives' })); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Domain'), { target: { value: 'conditioning' } });
      fireEvent.change(screen.getByLabelText('What this is trying to move'), { target: { value: 'Three hard rounds.' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add objective' })); });

    expect(screen.getByText('The reply was lost, but the objective was saved. The list shows it.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);
  });

  test('a lost session link that did not land says the session is not linked', async () => {
    await renderPage({ blocks: [blockRow()], loseReply: true, linkedSessions: [] });
    await pickAthlete('ath-1');
    await openSessions();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), { target: { value: 'run-1' } });
    });

    expect(screen.getByText('The reply was lost and the session is not linked. You can try again.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);
  });

  describe('a lost review, with a new one in the list', () => {
    const SENT = { review_id: 'rev-new', adherence_state: 'not_delivered', reason: 'Snow again.', reviewed_by_account_id: 'acct-me' };
    const NOT_KNOWN = "It is not known whether your review was recorded. Look at this plan's reviews before you send it again.";
    const sendAndLose = async (arrives: Record<string, unknown>[], signedInAs?: string) => {
      const stubs: Stubs = {
        blocks: [blockRow()], reviews: [reviewRow()], loseReply: true, signedInAs,
        onWrite: () => { stubs.reviews = [...arrives.map((one) => reviewRow(one)), reviewRow()]; },
      };
      await renderPage(stubs);
      await pickAthlete('ath-1');
      await openReview();
      fireEvent.change(screen.getByLabelText('How did it go'), { target: { value: 'not_delivered' } });
      fireEvent.change(screen.getByLabelText('Why'), { target: { value: '  Snow again. ' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record review' })); });
      return (screen.getByLabelText('Why') as HTMLTextAreaElement).value;
    };

    test("is recorded when it is this coach's and says what was sent, trimmed as the server stores it", async () => {
      expect(await sendAndLose([SENT, { ...SENT, review_id: 'rev-other', reviewed_by_account_id: 'acct-other' }], 'acct-me')).toBe('');
      expect(screen.getByText('The reply was lost, but the review was recorded. The list shows it.')).toBeTruthy();
    });

    test.each([
      ["is another coach's", { reviewed_by_account_id: 'acct-other' }, 'acct-me'],
      ["is this coach's and says something else", { reason: 'Something else.' }, 'acct-me'],
      ["is this coach's and says it went otherwise", { adherence_state: 'under_delivered' }, 'acct-me'],
      ['says the same, and nobody can tell whose it is', {}, undefined],
    ])('is not known when the new one %s, and the form keeps what was typed', async (_what, change, signedInAs) => {
      expect(await sendAndLose([{ ...SENT, ...change }], signedInAs)).toBe('  Snow again. ');
      expect(screen.getByText(NOT_KNOWN)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/was recorded\. The list|not in the list/);
    });

    test('is not in the list when none came, and nobody is asked who is signed in', async () => {
      expect(await sendAndLose([], 'acct-me')).toBe('  Snow again. ');
      expect(screen.getByText('The reply was lost and the review is not in the list. You can try again.')).toBeTruthy();
      expect((global.fetch as jest.Mock).mock.calls.some((call) => String(call[0]).includes('auth/session'))).toBe(false);
    });
  });

  test('a new plan whose reply is lost after the coach moved on: not known, and nobody is named', async () => {
    let release: (() => void) | undefined;
    await renderPage({ blocks: [], loseReply: true, holdWrite: () => new Promise<void>((resolve) => { release = resolve; }) });
    await pickAthlete('ath-1');
    await fillBlock();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save plan' })); });
    await pickAthlete('ath-2');
    await act(async () => { release?.(); });
    expect(screen.getByText(
      'It is not known whether something you submitted for the athlete you were on before was saved. Go back to them and check before you send it again.',
    )).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/did not go through/);
  });

  test('a lost review whose re-read fails claims nothing either way', async () => {
    await renderPage({ blocks: [blockRow()], loseReply: true, readsFailAfterWrite: true });
    await pickAthlete('ath-1');
    await openReview();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record review' }));
    });

    expect(screen.getByText('The reply was lost and the list could not be re-read. Check the list before trying again.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Nothing was stored/);
  });
});

// PROGNUM-1 (4C-F4, 4C-F5): a link or unlink re-reads the panels that count
// linked sessions, and only the newest read may paint.
describe('after a link or unlink, the other panels are read again', () => {
  const readsOf = (fetchMock: jest.Mock, part: string) => fetchMock.mock.calls
    .filter((call) => String(call[0]).includes(part) && (call[1]?.method ?? 'GET') === 'GET').length;

  test('unlinking re-reads outcomes and plan-versus-actual', async () => {
    const fetchMock = await renderPage({ blocks: [blockRow()], linkedSessions: [sessionRow()] });
    await pickAthlete('ath-1');
    await openSessions();
    const outcomesBefore = readsOf(fetchMock, 'session-objective-outcomes');
    const reviewBefore = readsOf(fetchMock, 'block-review');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    });

    expect(readsOf(fetchMock, 'session-objective-outcomes')).toBe(outcomesBefore + 1);
    expect(readsOf(fetchMock, 'block-review')).toBe(reviewBefore + 1);
  });

  test('linking does the same', async () => {
    const fetchMock = await renderPage({ blocks: [blockRow()] });
    await pickAthlete('ath-1');
    await openSessions();
    const outcomesBefore = readsOf(fetchMock, 'session-objective-outcomes');
    const reviewBefore = readsOf(fetchMock, 'block-review');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Link a session'), { target: { value: 'run-1' } });
    });

    expect(readsOf(fetchMock, 'session-objective-outcomes')).toBe(outcomesBefore + 1);
    expect(readsOf(fetchMock, 'block-review')).toBe(reviewBefore + 1);
  });

  test('an older outcomes read that lands after the newer one does not paint', async () => {
    const OBJ = [objectiveRow({ objective_id: 'obj-a', objective: 'Stop drifting to the ropes.', status: 'active' })];
    const LINKS = [{ run_id: 'run-1', objective_id: 'obj-a', linked_by_account_id: 'acct-coach-a' }];
    const fetchMock = await renderPage({
      blocks: [blockRow()], linkedSessions: [sessionRow()], objectives: OBJ, objectiveLinks: LINKS,
    });
    const base = global.fetch;
    const held: Array<(r: Response) => void> = [];
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('session-objective-outcomes') && (init?.method ?? 'GET') === 'GET') {
        return new Promise<Response>((resolve) => { held.push(resolve); });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    const answer = (rows: unknown[]) => ({ ok: true, status: 200, json: async () => ({ ok: true, outcomes: rows }) } as Response);

    await pickAthlete('ath-1');
    await openSessions();           // outcomes read #1 held
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    });                             // outcomes read #2 held
    expect(held.length).toBe(2);

    await act(async () => { held[1](answer([])); });
    await act(async () => { held[0](answer([outcomeRow({ note: 'Old outcome from before the unlink.' })])); });

    expect(document.body.textContent ?? '').not.toContain('Old outcome from before the unlink.');
    void fetchMock;
  });
});

