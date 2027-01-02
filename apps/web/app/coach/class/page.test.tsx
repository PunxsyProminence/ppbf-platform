/**
 * @jest-environment jsdom
 */

// The class screen (lane U2-6a; Overwatch GO 6a, Q4 = A, Q5 = A, Q6 = A, Q8 = A, Q10 = A).
// The live console and Gym TVs have their own suites; here they run for real except Gym TVs,
// which is a marker that records what the page hands it. The console runs for real behind a
// pass-through that records what the page hands it (lane SP14).

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachClassPage from './page';
import { classPlanStart } from '@/src/shared/sessionClassChoice';
import { COACH_TILES_REFRESH_MS } from '@/components/CoachLiveTiles';
import { WAITING_WORDS } from '@/components/SaveQueueNotice';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { resetSaveQueueForTests } from '@/src/lib/saveQueue';
import { writeGymTabletSignedOutAt } from '@/src/lib/gymTabletMark';

const gate: { roles: readonly string[] | null } = { roles: null };
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: readonly string[] }) => {
    gate.roles = allowedRoles;
    return children;
  },
}));

let search = new URLSearchParams();
jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  useSearchParams: () => search,
}));

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const tvPanel: { props: Record<string, unknown> | null } = { props: null };
jest.mock('@/components/GymTvPanel', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    tvPanel.props = props;
    return <section aria-label="Gym TVs (marker)" />;
  },
}));

const consoleSeen: { props: Record<string, unknown> | null; settles: Array<[string, boolean]>; events: string[] } = { props: null, settles: [], events: [] };
jest.mock('@/components/SessionScriptLiveDelivery', () => {
  const actual = jest.requireActual('@/components/SessionScriptLiveDelivery');
  const { useCallback, useRef } = jest.requireActual('react');
  const Real = actual.default;
  return {
    ...actual,
    __esModule: true,
    default: function Recorded(props: Record<string, unknown>) {
      consoleSeen.props = props;
      // A new function each render, as the page's own is: it notes each settle and hands it on.
      const onSettled = (run: { run_id: string }, current: boolean) => {
        consoleSeen.settles.push([run.run_id, current]);
        consoleSeen.events.push(`settle ${run.run_id} ${current}`);
        (props.onSettled as (run: unknown, current: boolean) => void)(run, current);
      };
      // The page's own is stable; so is this, which notes when the page hears of a run change.
      const latest = useRef(props.onRunChange);
      latest.current = props.onRunChange;
      const onRunChange = useCallback((run: { run_id: string }) => {
        consoleSeen.events.push(`run ${run.run_id}`);
        (latest.current as (run: unknown) => void)(run);
      }, []);
      return <Real {...props} onSettled={onSettled} onRunChange={onRunChange} />;
    },
  };
});

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body } as Response;
}

const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const YOUTH = { class_id: 'class-youth', title: 'Youth boxing', start_at: soon(-10), end_at: soon(50), held_by_other_session: false };
const ADULT = { class_id: 'class-adult', title: 'Adult boxing', start_at: soon(120), end_at: soon(180), held_by_other_session: false };

function plainRun(overrides: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1',
    run_id: 'ssrun_1',
    script_id: null,
    script_version: null,
    class_id: null,
    activity_id: null,
    delivered_by_account_id: 'acct_coach_1',
    delivered_on: '2026-11-19',
    athletes_present: null,
    blocks_completed: null,
    reset_protocol_used: false,
    deviation_note: '',
    what_worked: '',
    what_did_not: '',
    created_at: '2026-11-19T22:00:00.000Z',
    run_state: 'in_progress',
    started_at: '2026-11-19T22:00:00.000Z',
    ended_at: null,
    current_block_id: null,
    paused_at: null,
    paused_seconds: 0,
    elapsed_seconds: 60,
    is_paused: false,
    show_on_wall: false,
    ...overrides,
  };
}

const PAIN_EMPTY = { ok: true, windowDays: 7, truncated: false, painReports: [] };
function painRow(id: string, name: string) {
  return {
    nearMissId: id, athleteId: `ath_${id}`, athleteName: name, severity: 'moderate', painScore: 5,
    location: null, painType: null, observedAt: null, recordedAt: null, reporter: 'athlete', reviewed: null,
  };
}
const painReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/coach/pain-reports'));

/** The page's own reads and the start; everything the console reads answers empty. */
function serve(handlers: {
  live?: () => Response;
  classes?: unknown[] | 'fail';
  start?: (body: Record<string, unknown>) => Response;
  patch?: (body: Record<string, unknown>) => Response;
  tvs?: () => Response;
  pain?: () => Response | Promise<Response>;
  /** GET /runs/[runId]/athletes: who is marked here (the End session levels read it, lane SP14). */
  athletes?: () => Response;
  /** GET /runs?finish_answer=latest: the last finish's answer after a reload (FLOOR-1). Unset: none. */
  finish?: () => Response;
} = {}) {
  const posts: Array<Record<string, unknown>> = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('/api/pilot/session-scripts/runs/') && method === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (handlers.patch) return handlers.patch(body);
      throw new Error(`Unexpected PATCH: ${url}`);
    }
    if (url.includes('finish_answer=latest')) return handlers.finish ? handlers.finish() : jsonResponse({ finish: null });
    if (url.includes('classes=today')) {
      if (handlers.classes === 'fail') return jsonResponse({}, false, 500);
      return jsonResponse({ classes: handlers.classes ?? [] });
    }
    if (url === '/api/pilot/session-scripts/runs' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      posts.push(body);
      if (handlers.start) return handlers.start(body);
      throw new Error('Unexpected start');
    }
    if (url === '/api/pilot/session-scripts/runs') return handlers.live ? handlers.live() : jsonResponse({ run: null });
    if (url.includes('/api/pilot/gym-tvs')) return handlers.tvs ? handlers.tvs() : jsonResponse({ tvs: [] });
    if (url.endsWith('/timer')) return jsonResponse({ timer: null });
    if (url.endsWith('/athletes')) return handlers.athletes ? handlers.athletes() : jsonResponse({ present: [], gym: [] });
    if (url.endsWith('/safety-tags')) return jsonResponse({ held: [], restricted: [] });
    if (url.includes('/api/pilot/coach/pain-reports')) return handlers.pain ? handlers.pain() : jsonResponse(PAIN_EMPTY);
    return jsonResponse({ items: [] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, posts };
}

const tvReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/gym-tvs'));

async function open() {
  await act(async () => {
    render(<CoachClassPage />);
  });
}

beforeEach(() => {
  search = new URLSearchParams();
  gate.roles = null;
  tvPanel.props = null;
  consoleSeen.props = null;
  consoleSeen.settles = [];
  consoleSeen.events = [];
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('the page is gated to coach and admin, the gate Session Plans has (Q8 = A)', async () => {
  serve();
  await open();
  expect(gate.roles).toEqual(['coach', 'admin']);
  expect(screen.getByRole('heading', { name: 'Class screen' })).toBeInTheDocument();
});

test('no live session: today\'s classes and one Start, which starts the chosen class and opens the console here', async () => {
  const { posts } = serve({ classes: [YOUTH], start: () => jsonResponse({ run: plainRun({ class_id: 'class-youth' }) }) });
  await open();

  expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).not.toBeDisabled());
  await act(async () => {
    fireEvent.click(start);
  });

  expect(posts).toEqual([{ class_id: 'class-youth', class_plan: true }]);
  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  // Gym TVs sits on the same screen, told this run and that the coach is the one delivering it.
  expect(screen.getByLabelText('Gym TVs (marker)')).toBeInTheDocument();
  expect(tvPanel.props).toEqual(expect.objectContaining({
    liveRun: { run_id: 'ssrun_1', show_on_wall: false },
    liveRunKnown: true,
    coachAccountId: 'acct_coach_1',
  }));
});

test('a double tap on Start starts one session', async () => {
  let finish: ((value: Response) => void) | null = null;
  const { posts } = serve({ classes: [], start: () => jsonResponse({ run: plainRun() }) });
  const base = global.fetch;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/pilot/session-scripts/runs' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Promise<Response>((resolve) => { finish = resolve; });
    }
    return base(input, init);
  }) as unknown as typeof fetch;
  await open();

  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).not.toBeDisabled());
  await act(async () => {
    fireEvent.click(start);
    fireEvent.click(start);
  });
  await act(async () => {
    finish?.(jsonResponse({ run: plainRun() }));
  });
  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(posts).toEqual([{}]);
});

test('?class=<id> chooses that class when it is one of today\'s free classes, over the clock default', async () => {
  search = new URLSearchParams('class=class-adult');
  const { posts } = serve({ classes: [YOUTH, ADULT], start: () => jsonResponse({ run: plainRun({ class_id: 'class-adult' }) }) });
  await open();

  expect(await screen.findByRole('radio', { name: /Adult boxing/ })).toBeChecked();
  expect(screen.getByRole('radio', { name: /Youth boxing/ })).not.toBeChecked();
  expect(screen.queryByText("That class is not one of today's free classes.")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  });
  expect(posts).toEqual([{ class_id: 'class-adult', class_plan: true }]);
});

test.each([
  ['not on today\'s list', 'class-gone', [YOUTH]],
  ['held by another live session', 'class-adult', [YOUTH, { ...ADULT, held_by_other_session: true }]],
])('?class=<id> that is %s is not chosen, and the page says so', async (_label, wanted, classes) => {
  search = new URLSearchParams(`class=${wanted}`);
  serve({ classes });
  await open();

  expect(await screen.findByText("That class is not one of today's free classes.")).toBeInTheDocument();
  // The picker's own default stands: the one class under way.
  expect(screen.getByRole('radio', { name: /Youth boxing/ })).toBeChecked();
});

test('a live session on arrival: the console and Gym TVs, no Start, and nothing is started', async () => {
  const { fetchMock, posts } = serve({ live: () => jsonResponse({ run: plainRun() }) });
  await open();

  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(screen.getByLabelText('Gym TVs (marker)')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  expect(posts).toEqual([]);
  // The POSTs the page makes on load are reads: the SHADOW queue's count (CoachLiveTiles), and the
  // kept-save queue's account check (W4 item 7; the session route takes only POST).
  const otherPosts = fetchMock.mock.calls.filter(([url, init]) => (init as RequestInit | undefined)?.method === 'POST'
    && String(url) !== '/api/pilot/shadow/review-projection'
    && !String(url).endsWith('/api/pilot/auth/session'));
  expect(otherPosts).toEqual([]);
});

test('the screen names the saves this page keeps: a pause sent on a lost connection is listed as not saved yet (W4 item 7)', async () => {
  resetSaveQueueForTests();
  createPersistentRoleSession('coach');
  serve({
    live: () => jsonResponse({ run: plainRun() }),
    patch: () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const base = global.fetch;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/pilot/auth/session')
    ? jsonResponse({ authenticated: true, account_id: 'acct_coach_1' })
    : base(input, init))) as unknown as typeof fetch;
  await open();

  const pause = await screen.findByRole('button', { name: 'Pause session' });
  await act(async () => {
    fireEvent.click(pause);
  });
  const waiting = (await screen.findByText(WAITING_WORDS)).closest('[role="status"]') as HTMLElement;
  expect(within(waiting).getByText('Pause session')).toBeInTheDocument();
  cleanup(); // Mounted, the console asks who is signed in after a drop, and that answer would outlive the reset.
  act(() => {
    resetSaveQueueForTests();
  });
});

test('a failed live-session check says a session may exist, and Start stays off, as it says', async () => {
  const { posts } = serve({ live: () => jsonResponse({}, false, 500), classes: [YOUTH] });
  await open();

  expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('Whether you have a session in progress could not be checked.');
  expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
  const start = screen.getByRole('button', { name: 'Start' });
  expect(start).toBeDisabled();
  fireEvent.click(start);
  expect(posts).toEqual([]);
});

test('?restored=1 (a start elsewhere found this session running): the screen says it was restored, not restarted', async () => {
  search = new URLSearchParams('restored=1');
  serve({ live: () => jsonResponse({ run: plainRun() }) });
  await open();
  expect(await screen.findByText('You already had a session in progress. It has been restored, not restarted.')).toBeInTheDocument();
});

test('without ?restored=1 a session found on arrival carries no restored notice', async () => {
  serve({ live: () => jsonResponse({ run: plainRun() }) });
  await open();
  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(screen.queryByText(/restored, not restarted/)).toBeNull();
});

// Both reviewers of 4da00ae: Gym TVs held the switch value the page loaded with, so it told the
// coach to switch on a control that was already on, or showed "your session" after it was off.
test('Gym TVs follows the console: the switch it is told is the server\'s latest, and it names this screen\'s switch', async () => {
  serve({
    live: () => jsonResponse({ run: plainRun() }),
    patch: (body) => jsonResponse({ run: plainRun({ show_on_wall: body.show === true }) }),
  });
  await open();
  await screen.findByRole('heading', { name: 'Plain session' });
  expect(tvPanel.props).toEqual(expect.objectContaining({
    liveRun: { run_id: 'ssrun_1', show_on_wall: false },
    tvSwitch: { name: 'Allow on a TV', place: 'above' },
  }));

  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
  });
  expect(tvPanel.props?.liveRun).toEqual({ run_id: 'ssrun_1', show_on_wall: true });

  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
  });
  expect(tvPanel.props?.liveRun).toEqual({ run_id: 'ssrun_1', show_on_wall: false });
});

test('when Gym TVs finds the session ended elsewhere, the console goes and the screen says why; ?class is not chosen again', async () => {
  search = new URLSearchParams('class=class-adult');
  let live = true;
  serve({
    live: () => jsonResponse({ run: live ? plainRun() : null }),
    classes: [YOUTH, ADULT],
  });
  await open();
  await screen.findByRole('heading', { name: 'Plain session' });

  live = false;
  await act(async () => {
    await (tvPanel.props?.onRunStale as () => Promise<void>)();
  });

  expect(screen.getByText('This session is no longer live on the server. Nothing further can be recorded through this screen.')).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Plain session' })).toBeNull();
  expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument();
  // The clock default stands; the link's class was for the session that has gone.
  expect(await screen.findByRole('radio', { name: /Youth boxing/ })).toBeChecked();
});

test('when Gym TVs finds another session live, the screen shows that one', async () => {
  let other = false;
  serve({ live: () => jsonResponse({ run: other ? plainRun({ run_id: 'ssrun_2', show_on_wall: true }) : plainRun() }) });
  await open();
  await screen.findByRole('heading', { name: 'Plain session' });

  other = true;
  await act(async () => {
    await (tvPanel.props?.onRunStale as () => Promise<void>)();
  });
  expect(tvPanel.props?.liveRun).toEqual({ run_id: 'ssrun_2', show_on_wall: true });
});

test('a start refused as already live shows the running session, restored, never a second start', async () => {
  let liveReads = 0;
  const { posts } = serve({
    classes: [],
    live: () => {
      liveReads += 1;
      return jsonResponse({ run: liveReads === 1 ? null : plainRun({ elapsed_seconds: 240 }) });
    },
    start: () => jsonResponse({ error: 'SESSION_RUN_ALREADY_LIVE' }, false, 409),
  });
  await open();
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).not.toBeDisabled());
  await act(async () => {
    fireEvent.click(start);
  });

  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(screen.getByText('You already had a session in progress. It has been restored, not restarted.').closest('[role="status"]')).not.toBeNull();
  expect(posts).toHaveLength(1);
});

// FLOOR-1 (27D-F4): the start's answer was lost and the re-read found the session live. This press
// may be what started it, so it is not called restored.
test('a start whose answer was lost, found live on the re-read, opens it as live, not "restored"', async () => {
  let liveReads = 0;
  const { posts } = serve({
    classes: [],
    live: () => {
      liveReads += 1;
      return jsonResponse({ run: liveReads === 1 ? null : plainRun({ elapsed_seconds: 5 }) });
    },
    start: () => jsonResponse(null, false, 502),
  });
  await open();
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).not.toBeDisabled());
  await act(async () => {
    fireEvent.click(start);
  });

  expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
  expect(screen.getByText('Your session is live.').closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByText(/restored, not restarted/)).toBeNull();
  expect(posts).toHaveLength(1);
});

test('a refused start shows the route\'s words beside Start, and nothing goes live', async () => {
  serve({
    classes: [YOUTH],
    start: () => jsonResponse({ error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' }, false, 409),
  });
  await open();
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).not.toBeDisabled());
  await act(async () => {
    fireEvent.click(start);
  });

  expect(await screen.findByRole('alert')).toHaveTextContent('Another live session is already running this class.');
  expect(screen.queryByRole('heading', { name: 'Plain session' })).toBeNull();
});

test('a settled session leaves the console, says so, and offers Start again', async () => {
  serve({
    live: () => jsonResponse({ run: plainRun() }),
    patch: (body) => jsonResponse({ run: plainRun({ run_state: body.run_state, ended_at: '2026-11-19T23:00:00.000Z' }) }),
  });
  await open();
  fireEvent.click(await screen.findByText('End session...'));
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Record as completed' }));
  });

  expect(await screen.findByText(/recorded as completed/i)).toBeInTheDocument();
  expect(screen.getByText(/can no longer be changed/)).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Plain session' })).toBeNull();
  expect(screen.queryByLabelText('Gym TVs (marker)')).toBeNull();
});

// SP-14 (lane SP14, plan PR #2410 section 6): what the finish answered for the contact levels sent
// with it shows under the settled line, with the members' names; an answer without them, today's line only.
describe('the contact levels a settled session answered (lane SP14)', () => {
  const MARKED = {
    present: [
      { athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-11-19T22:05:00.000Z' },
      { athlete_id: 'ath-2', full_name: 'Ben Ortiz', marked_at: '2026-11-19T22:06:00.000Z' },
      { athlete_id: 'ath-3', full_name: 'Cy Marsh', marked_at: '2026-11-19T22:07:00.000Z' },
    ],
    // The route names who is marked here from the gym's own list (runs/[runId]/athletes/route.ts:87-88).
    gym: [
      { athlete_id: 'ath-1', full_name: 'Ada Reyes' },
      { athlete_id: 'ath-2', full_name: 'Ben Ortiz' },
      { athlete_id: 'ath-3', full_name: 'Cy Marsh' },
      { athlete_id: 'ath-4', full_name: 'Dee Lowe' },
    ],
  };
  const P22_WORDS = 'A USA Boxing medical restriction is on file for this member. No sparring until 2026-12-01. Training below sparring still saves.';
  const NOTE = {
    key: 'no_current_physical', athlete_id: 'ath-2', text: 'No current physical on file: test text.',
    sources: ['EXT-USAMB-PHYS'], lines: [], display: 'full', event_id: '22222222-2222-4222-8222-222222222222',
  };
  const settledRun = (body: Record<string, unknown>) => plainRun({ run_state: body.run_state, ended_at: '2026-11-19T23:00:00.000Z' });
  // A test that fails half way never leaves its fake timers or kept saves to the next (reviewer B).
  afterEach(() => {
    cleanup(); // Mounted, the console asks who is signed in after a drop, and that answer would outlive the reset.
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  async function finishWithLevels() {
    await act(async () => { fireEvent.click(await screen.findByText('End session...')); });
    fireEvent.change(screen.getByLabelText('Contact level: Ada Reyes'), { target: { value: 'open_sparring' } });
    fireEvent.change(screen.getByLabelText('Contact level: Ben Ortiz'), { target: { value: 'controlled_sparring' } });
    fireEvent.change(screen.getByLabelText('Contact level: Cy Marsh'), { target: { value: 'conditioned' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); });
  }

  test('after a settle, P22\'s words, the members no longer marked here and the notes show under the line, named', async () => {
    const sent: Array<Record<string, unknown>> = [];
    serve({
      live: () => jsonResponse({ run: plainRun() }),
      athletes: () => jsonResponse(MARKED),
      patch: (body) => {
        sent.push(body);
        return jsonResponse({
          run: settledRun(body),
          contact_levels: {
            state: 'saved',
            saved: [{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }],
            not_saved: [
              { athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` },
              { athlete_id: 'ath-3', reason: 'not_marked_present' },
            ],
          },
          medical_restriction_notes: [],
          app_notes: { notes: [NOTE], unchecked: [] },
        });
      },
    });
    await open();
    await finishWithLevels();

    expect(sent).toEqual([{
      action: 'finish', run_state: 'completed', athletes_present: 3,
      athlete_contact_levels: [
        { athlete_id: 'ath-1', contact_level: 'open_sparring' },
        { athlete_id: 'ath-2', contact_level: 'controlled_sparring' },
        { athlete_id: 'ath-3', contact_level: 'conditioned' },
      ],
      levels_shown: ['ath-1', 'ath-2', 'ath-3'],
    }]);
    const line = await screen.findByText(/recorded as completed/i);
    const outcome = screen.getByTestId('contact-levels-outcome');
    // Under the settled line, not above it.
    expect(line.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(outcome).getByTestId('contact-levels-p22')).toHaveTextContent(`Ada Reyes: Not saved: ${P22_WORDS}`);
    expect(within(outcome).getByTestId('contact-levels-not-marked')).toHaveTextContent(
      'Cy Marsh was no longer marked here when the session ended, so no contact level was saved for them.',
    );
    expect(within(outcome).getByTestId('app-note-no_current_physical')).toHaveTextContent('About Ben Ortiz.');
    expect(within(outcome).getByRole('button', { name: 'Seen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });

  test('an answer without the extras shows today\'s line only', async () => {
    serve({
      live: () => jsonResponse({ run: plainRun() }),
      athletes: () => jsonResponse(MARKED),
      patch: (body) => jsonResponse({ run: settledRun(body) }),
    });
    await open();
    await act(async () => { fireEvent.click(await screen.findByText('End session...')); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); });

    expect(await screen.findByText(/recorded as completed/i)).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
  });

  test('levels sent whose answer names none: the card says whether they were saved could not be checked', async () => {
    serve({
      live: () => jsonResponse({ run: plainRun() }),
      athletes: () => jsonResponse(MARKED),
      patch: (body) => jsonResponse({ run: settledRun(body) }),
    });
    await open();
    await finishWithLevels();

    const line = await screen.findByText(/recorded as completed/i);
    const outcome = screen.getByTestId('contact-levels-outcome');
    expect(line.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(outcome).getByTestId('contact-levels-unchecked')).toHaveTextContent(
      'Whether the contact levels sent with this finish were saved could not be checked.',
    );
  });

  test('a drop of the kept saves (a sign-out or another account) takes the members\' lines away', async () => {
    serve({
      live: () => jsonResponse({ run: plainRun() }),
      athletes: () => jsonResponse(MARKED),
      patch: (body) => jsonResponse({
        run: settledRun(body),
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      }),
    });
    await open();
    await finishWithLevels();
    expect(await screen.findByTestId('contact-levels-outcome')).toBeInTheDocument();

    // resetSaveQueueForTests runs the queue's own drop (dropAll), the one every sign-out, account
    // change and 401 takes; the generation moves and each subscriber is told.
    act(() => { resetSaveQueueForTests(); });
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText('Cy Marsh', { exact: false })).toBeNull();
  });

  test('a start that is refused still takes the last session\'s lines away, with the line they sat under', async () => {
    // Live until it is finished; after that the coach has none (the refusal is another coach's class).
    let finished = false;
    serve({
      live: () => jsonResponse({ run: finished ? null : plainRun() }),
      athletes: () => jsonResponse(MARKED),
      start: () => jsonResponse({ error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' }, false, 409),
      patch: (body) => jsonResponse({
        run: settledRun(body),
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      }),
    });
    await open();
    await finishWithLevels();
    expect(await screen.findByTestId('contact-levels-outcome')).toBeInTheDocument();
    finished = true;

    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).not.toBeDisabled());
    await act(async () => { fireEvent.click(start); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Another live session is already running this class.');
    expect(screen.queryByText(/recorded as completed/i)).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
  });

  test('the next session\'s start takes the last session\'s lines away', async () => {
    serve({
      live: () => jsonResponse({ run: plainRun() }),
      athletes: () => jsonResponse(MARKED),
      start: () => jsonResponse({ run: plainRun({ run_id: 'ssrun_2' }) }),
      patch: (body) => jsonResponse({
        run: settledRun(body),
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      }),
    });
    await open();
    await finishWithLevels();
    expect(await screen.findByTestId('contact-levels-outcome')).toBeInTheDocument();

    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).not.toBeDisabled());
    await act(async () => { fireEvent.click(start); });
    expect(await screen.findByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
  });

  // Reviewer finding (SP14-3, before it opened), and OVERWATCH 7419556953 on #2432 (A): a kept finish
  // whose answer lands after a newer session started never takes the newer session off the screen. Its
  // own line says it was an earlier session, with its levels' lines under it, until the next start.
  /**
   * Session 1 is finished here, with a level for Cy, and the answer is lost. Gym TVs finds no live
   * session, so the console goes. Session 2 starts, and then the kept finish for session 1 is sent
   * again: its answer lands now. Fake timers stay on until the caller ends the test.
   */
  async function lateSettleWhileSession2IsLive(): Promise<{ sends: () => number; region: HTMLElement }> {
    jest.useFakeTimers();
    resetSaveQueueForTests();
    createPersistentRoleSession('coach');
    let liveNow: unknown = plainRun();
    let sends = 0;
    serve({
      live: () => jsonResponse({ run: liveNow }),
      athletes: () => jsonResponse(MARKED),
      start: () => { liveNow = plainRun({ run_id: 'ssrun_2' }); return jsonResponse({ run: liveNow }); },
      patch: (body) => {
        sends += 1;
        // The first send lands but its answer is lost; the resend's answer carries the levels.
        if (sends === 1) { liveNow = null; throw new TypeError('Failed to fetch'); }
        // The third is session 2's own finish (no levels set there).
        if (sends === 3) {
          const own = jsonResponse({ run: { ...settledRun(body), run_id: 'ssrun_2' } });
          return Object.assign(own, { clone: () => own });
        }
        const answer = jsonResponse({
          run: settledRun(body),
          replayed: true,
          contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
          medical_restriction_notes: [],
        });
        // The kept save reads its answer through a clone (saveQueue's answerOf).
        return Object.assign(answer, { clone: () => answer });
      },
    });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/pilot/auth/session')
      ? jsonResponse({ authenticated: true, account_id: 'acct_coach_1' })
      : base(input, init))) as unknown as typeof fetch;
    await open();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(await screen.findByText('End session...')); await jest.advanceTimersByTimeAsync(0); });
    fireEvent.change(screen.getByLabelText('Contact level: Cy Marsh'), { target: { value: 'conditioned' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); await jest.advanceTimersByTimeAsync(0); });
    expect(sends).toBe(1);
    // Gym TVs says the session is not live: the page reads again, finds none, and the console goes.
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    const start = await screen.findByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(start); await jest.advanceTimersByTimeAsync(0); });
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    // Before the kept finish's answer lands, the newer session carries none of its lines.
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    // The status region is on the page, empty, before the words arrive, so they are announced.
    const region = screen.getByTestId('earlier-settled-region');
    expect(region).toBeEmptyDOMElement();
    // The kept finish is sent again and its answer lands now.
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(sends).toBe(2);
    return { sends: () => sends, region };
  }

  test('a kept finish that lands while a newer session is live: that session\'s console stays, and the earlier one\'s line and lines show until the next start', async () => {
    const { sends, region } = await lateSettleWhileSession2IsLive();
    // Session 2 stays: its console, Gym TVs under it, and the run Gym TVs works from.
    expect(screen.getByText('End session...')).toBeInTheDocument();
    expect(screen.getByLabelText('Gym TVs (marker)')).toBeInTheDocument();
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    expect(screen.queryByText(/This session was recorded/)).toBeNull();
    const earlier = screen.getByTestId('earlier-settled');
    expect(earlier).toHaveTextContent('An earlier session was recorded as completed. It is settled and can no longer be changed from this screen.');
    // Said once, in the region that was already on the page.
    expect(screen.getAllByText(/An earlier session was recorded/)).toHaveLength(1);
    expect(screen.getByTestId('earlier-settled-region')).toBe(region);
    // Information on mat-paper: the words in their own t-body inside the card (dark ink), never a voice
    // class on the card itself, and inside the kiosk surface that sets them to the 19.1px floor.
    expect(earlier).toHaveClass('mat-paper');
    expect(earlier).not.toHaveClass('t-body');
    expect(earlier.querySelector('p.t-body')).toHaveTextContent('An earlier session was recorded as completed.');
    expect(earlier.closest('[data-surface="kiosk"]')).not.toBeNull();
    expect(earlier.closest('[role="status"]')).toBe(region);
    const outcome = screen.getByTestId('contact-levels-outcome');
    expect(earlier.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(outcome).getByTestId('contact-levels-not-marked')).toHaveTextContent(
      'Cy Marsh was no longer marked here when the session ended, so no contact level was saved for them.',
    );
    expect(screen.queryByRole('alert')).toBeNull();

    // Session 2 is finished here: its own line, and the earlier one's stay until the next start.
    await act(async () => { fireEvent.click(screen.getByText('End session...')); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(sends()).toBe(3);
    expect(screen.getByText('This session was recorded as completed. It is settled and can no longer be changed from this screen.')).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toBeInTheDocument();
    expect(screen.getByTestId('contact-levels-outcome')).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(next); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  test('a drop of the kept saves takes an earlier session\'s line and lines away, and session 2 stays', async () => {
    await lateSettleWhileSession2IsLive();
    expect(screen.getByTestId('earlier-settled')).toBeInTheDocument();
    expect(screen.getByTestId('contact-levels-outcome')).toBeInTheDocument();
    act(() => { resetSaveQueueForTests(); });
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.getByText('End session...')).toBeInTheDocument();
    jest.useRealTimers();
  });

  // Reviewer A on 5901646: the other orders a late settle can take. Session 1 is finished with a
  // level for Cy and the answer is lost; the kept finish is sent again 15s later.
  function lateServe(extra: (url: string, init?: RequestInit) => Response | Promise<Response> | null, opts: { replayRun?: boolean; startPending?: boolean; refusePause?: boolean } = {}) {
    jest.useFakeTimers();
    resetSaveQueueForTests();
    createPersistentRoleSession('coach');
    const state = { liveNow: plainRun() as unknown, sends: 0, releaseStart: null as null | (() => void) };
    serve({
      live: () => jsonResponse({ run: state.liveNow }),
      athletes: () => jsonResponse(MARKED),
      start: (() => {
        if (!opts.startPending) { state.liveNow = plainRun({ run_id: 'ssrun_2' }); return jsonResponse({ run: state.liveNow }); }
        return new Promise<Response>((resolve) => {
          state.releaseStart = () => { state.liveNow = plainRun({ run_id: 'ssrun_2' }); resolve(jsonResponse({ run: state.liveNow })); };
        });
      }) as unknown as (body: Record<string, unknown>) => Response,
      patch: (body) => {
        state.sends += 1;
        if (state.sends === 1) { state.liveNow = null; throw new TypeError('Failed to fetch'); }
        if (body.action === 'pause' && opts.refusePause) {
          const refused = jsonResponse({ error: 'SESSION_RUN_PAUSE_REFUSED' }, false, 400);
          return Object.assign(refused, { clone: () => refused });
        }
        const answer = jsonResponse({
          run: settledRun(body),
          replayed: true,
          contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
          medical_restriction_notes: [],
        });
        return Object.assign(answer, { clone: () => answer });
      },
    });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
      const own = await extra(url, init);
      if (own) return own;
      return base(input, init);
    }) as unknown as typeof fetch;
    return state;
  }
  async function finishSession1AnswerLost(record = 'Record as completed') {
    await open();
    await act(async () => { await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(await screen.findByText('End session...')); await jest.advanceTimersByTimeAsync(0); });
    fireEvent.change(screen.getByLabelText('Contact level: Cy Marsh'), { target: { value: 'conditioned' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: record })); await jest.advanceTimersByTimeAsync(0); });
  }
  const THIS_LINE = 'This session was recorded as completed. It is settled and can no longer be changed from this screen.';
  const EARLIER_LINE = 'An earlier session was recorded as completed. It is settled and can no longer be changed from this screen.';
  /** Session 2's console is up, with session 1's line and Cy's line above it as an earlier session's. */
  function expectSession2UnderSession1sLines() {
    // The console's own control (its End panel can be open from session 1's finish).
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    expect(screen.getByLabelText('Gym TVs (marker)')).toBeInTheDocument();
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    expect(screen.queryByText(/This session was recorded/)).toBeNull();
    expect(screen.getAllByText(EARLIER_LINE)).toHaveLength(1);
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
  }

  test('a late settle that lands while Start is on its way is an earlier session\'s: session 2 comes up under its line', async () => {
    const state = lateServe(() => null, { startPending: true });
    await finishSession1AnswerLost();
    expect(state.sends).toBe(1);
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    const start = await screen.findByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(start); await jest.advanceTimersByTimeAsync(0); });
    // Start is on its way; the kept finish is sent again and its answer lands first.
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(state.sends).toBe(2);
    // From the press on, the screen is about the session being started: the finish that landed is
    // an earlier session's even before the start's answer comes back.
    expect(screen.queryByText(THIS_LINE)).toBeNull();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    await act(async () => { state.releaseStart!(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('End session...')).toBeInTheDocument();
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    expect(screen.queryByText(THIS_LINE)).toBeNull();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  test('a late settle after session 2 was shown and has gone is an earlier session\'s: the words about session 2 stay', async () => {
    const state = lateServe(() => null);
    await finishSession1AnswerLost();
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    const start = await screen.findByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(start); await jest.advanceTimersByTimeAsync(0); });
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    // Session 2 ends elsewhere; Gym TVs finds none live: the console goes with the words about it.
    state.liveNow = null;
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    // Session 1's kept finish lands now: it is not "this session" (session 2 was the last shown).
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(state.sends).toBe(2);
    expect(screen.queryByText(THIS_LINE)).toBeNull();
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  test('a console that took session 2 over in place, then session 1\'s finish lands: session 2\'s refusals are still said, and its end is still found', async () => {
    let gone2 = false;
    const state = lateServe((url) => {
      // The round clock's 10s read: session 1 has ended (its finish landed), and the coach started
      // session 2 on another device meanwhile.
      if (url.endsWith('/runs/ssrun_1/timer') && state.liveNow === null) {
        state.liveNow = plainRun({ run_id: 'ssrun_2' });
        return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      }
      if (url.endsWith('/runs/ssrun_2/timer') && gone2) return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      return null;
    }, { refusePause: true });
    await finishSession1AnswerLost();
    expect(state.sends).toBe(1);
    // The clock's read (10s) comes before the queue's resend (15s): the console takes ssrun_2 in place.
    await act(async () => { await jest.advanceTimersByTimeAsync(10_500); });
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    // The kept finish for ssrun_1 lands: an earlier session's; the console stays on ssrun_2.
    await act(async () => { await jest.advanceTimersByTimeAsync(6_000); });
    expect(state.sends).toBe(2);
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    // A refused pause of session 2 is said, as on any console.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pause session' })); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    expect(state.sends).toBe(3);
    expect(screen.getByText(/did not go through/i)).toBeInTheDocument();
    // Session 2 ends elsewhere: the round clock says so, and the console finds it and goes.
    state.liveNow = null;
    gone2 = true;
    await act(async () => { await jest.advanceTimersByTimeAsync(10_500); });
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause session' })).toBeNull();
    // The earlier session's line stays until the next start.
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  // Reviewer B on 5901646: the page marks which session the screen is about where that is set, not
  // after a render. Gym TVs finds session 2 live in session 1's place, and session 1's kept finish
  // answer lands some turns before or after that answer. Whichever lands first, session 2 is on the
  // screen at the end: never session 1's settle taking session 2 off once it is known. The window
  // where that could happen is a few turns wide and moves with React, so every spacing from 0 to 50
  // turns is tried. At every spacing, nothing above session 2's console says "This session", and
  // session 1's line and lines are there as an earlier session's (reviewer on 5556e84).
  test('session 2 found live in session 1\'s place, and session 1\'s finish lands just before or after: session 2 stays, whatever the spacing', async () => {
    const answer = () => {
      const body = jsonResponse({
        run: settledRun({ run_state: 'completed' }),
        replayed: true,
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      });
      return Object.assign(body, { clone: () => body });
    };
    for (let turns = 0; turns <= 50; turns += 1) {
      let hold = false;
      const held: { live?: (response: Response) => void; resend?: (response: Response) => void } = {};
      const state = lateServe((url, init) => {
        const method = init?.method ?? 'GET';
        if (!hold) return null;
        if (url === '/api/pilot/session-scripts/runs' && method === 'GET' && !held.live) return new Promise<Response>((resolve) => { held.live = resolve; });
        if (url.includes('/runs/ssrun_1') && method === 'PATCH' && !held.resend) return new Promise<Response>((resolve) => { held.resend = resolve; });
        if (url.endsWith('/timer')) return new Promise<Response>(() => {});
        return null;
      });
      await finishSession1AnswerLost();
      expect(state.sends).toBe(1);
      hold = true;
      // Gym TVs says session 1 is not live: the page asks what is, and the answer waits.
      await act(async () => { void (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
      // The kept finish is sent again; its answer waits too.
      await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
      expect(held.live && held.resend).toBeTruthy();
      await act(async () => {
        held.resend!(answer());
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        held.live!(jsonResponse({ run: plainRun({ run_id: 'ssrun_2' }) }));
      });
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      try {
        expectSession2UnderSession1sLines();
      } catch (error) {
        throw new Error(`answers ${turns} turns apart: ${(error as Error).message}`);
      }
      act(() => { resetSaveQueueForTests(); });
      cleanup();
      jest.useRealTimers();
      tvPanel.props = null;
    }
  }, 60_000);

  // Reviewer on 5556e84: the same race, with the console taking session 2 over in place (its round
  // clock finds session 1 no longer live) while session 1's kept finish answer is on its way. The
  // console knows its run at once; the page hears it after a render. Every spacing from 0 to 50 turns.
  // Where the finish lands while the console is still on session 1, that is this session's own
  // settle and the console goes, as it always has; once the console is on session 2 (it hands the
  // settle over as not its run), session 2 stays under session 1's lines. Both orders must occur,
  // and at some spacing the console must say "not my run" before the page has heard it changed run:
  // the window the console's word closes (reviewer on e3a0183d).
  test('the console takes session 2 over in place while session 1\'s finish lands just before or after: session 2 stays, whatever the spacing', async () => {
    const answer = () => {
      const body = jsonResponse({
        run: settledRun({ run_state: 'completed' }),
        replayed: true,
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      });
      return Object.assign(body, { clone: () => body });
    };
    const orders = new Set<boolean>();
    let aheadOfThePage = 0;
    for (let turns = 0; turns <= 50; turns += 1) {
      let timerRefused = false;
      const held: { live?: (response: Response) => void; resend?: (response: Response) => void } = {};
      const box: { state?: { liveNow: unknown } } = {};
      box.state = lateServe((url, init) => {
        const method = init?.method ?? 'GET';
        if (url.endsWith('/runs/ssrun_1/timer') && box.state?.liveNow === null && !timerRefused) {
          timerRefused = true;
          box.state.liveNow = plainRun({ run_id: 'ssrun_2' });
          return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
        }
        if (!timerRefused) return null;
        if (url.endsWith('/timer')) return new Promise<Response>(() => {});
        if (url === '/api/pilot/session-scripts/runs' && method === 'GET' && !held.live) return new Promise<Response>((resolve) => { held.live = resolve; });
        if (url.includes('/runs/ssrun_1') && method === 'PATCH' && !held.resend) return new Promise<Response>((resolve) => { held.resend = resolve; });
        return null;
      });
      consoleSeen.settles = [];
      consoleSeen.events = [];
      await finishSession1AnswerLost();
      // The clock's read (10s) asks what is live; the queue's resend (15s) goes out; both answers wait.
      await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
      expect(held.live && held.resend).toBeTruthy();
      await act(async () => {
        held.resend!(answer());
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        held.live!(jsonResponse({ run: plainRun({ run_id: 'ssrun_2' }) }));
      });
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      try {
        expect(consoleSeen.settles).toEqual([['ssrun_1', expect.any(Boolean)]]);
        const [[, current]] = consoleSeen.settles;
        orders.add(current);
        const said = consoleSeen.events.indexOf('settle ssrun_1 false');
        const heard = consoleSeen.events.indexOf('run ssrun_2');
        if (said !== -1 && (heard === -1 || said < heard)) aheadOfThePage += 1;
        if (current) {
          expect(screen.getByText(THIS_LINE)).toBeInTheDocument();
          expect(screen.queryByRole('button', { name: 'Pause session' })).toBeNull();
          expect(screen.queryByTestId('earlier-settled')).toBeNull();
          expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
        } else {
          expectSession2UnderSession1sLines();
        }
      } catch (error) {
        throw new Error(`answers ${turns} turns apart: ${(error as Error).message}`);
      }
      act(() => { resetSaveQueueForTests(); });
      cleanup();
      jest.useRealTimers();
      tvPanel.props = null;
    }
    expect([...orders].sort()).toEqual([false, true]);
    expect(aheadOfThePage).toBeGreaterThan(0);
  }, 60_000);

  test('a settle the console hands over as not its current run is an earlier session\'s, before the page hears the console changed run', async () => {
    serve({ live: () => jsonResponse({ run: plainRun() }), athletes: () => jsonResponse(MARKED) });
    await open();
    expect(await screen.findByText('End session...')).toBeInTheDocument();
    const onSettled = consoleSeen.props?.onSettled as (run: Record<string, unknown>, current: boolean) => void;
    // The screen is still about ssrun_1; the console says ssrun_1 is not the run it is on now.
    await act(async () => { onSettled({ run_id: 'ssrun_1', script_id: null, run_state: 'completed' }, false); });
    expect(screen.getByText('End session...')).toBeInTheDocument();
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_1' }));
    expect(screen.queryByText(/This session was recorded/)).toBeNull();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
  });

  test('the same earlier session handed over again replaces its own line and lines; another keeps its own', async () => {
    serve({ live: () => jsonResponse({ run: plainRun({ run_id: 'ssrun_9' }) }), athletes: () => jsonResponse(MARKED) });
    await open();
    expect(await screen.findByText('End session...')).toBeInTheDocument();
    const onSettled = consoleSeen.props?.onSettled as (run: Record<string, unknown>, current: boolean) => void;
    const levels = {
      answer: { contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] }, medical_restriction_notes: [] },
      names: { 'ath-3': 'Cy Marsh' },
      sent: ['ath-3'],
    };
    await act(async () => { onSettled({ run_id: 'ssrun_7', script_id: null, run_state: 'completed', levels }, true); });
    await act(async () => { onSettled({ run_id: 'ssrun_8', script_id: null, run_state: 'abandoned' }, false); });
    expect(screen.getAllByTestId('earlier-settled')).toHaveLength(2);
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    // ssrun_7's settle handed over again (a second answer for the same finish, here without its
    // levels): its own card is replaced, and its lines go.
    await act(async () => { onSettled({ run_id: 'ssrun_7', script_id: null, run_state: 'completed' }, false); });
    const cards = screen.getAllByTestId('earlier-settled');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('An earlier session was recorded as abandoned. It is settled and can no longer be changed from this screen.');
    expect(cards[1]).toHaveTextContent(EARLIER_LINE);
    expect(screen.getAllByText(EARLIER_LINE)).toHaveLength(1);
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.getByText('End session...')).toBeInTheDocument();
  });

  /**
   * Session 1's own settle lands while Gym TVs' re-check is on its way; that answer is held until
   * the caller releases it with the run it names.
   */
  async function ownSettleThenRecheck(): Promise<(run: unknown) => Promise<void>> {
    let hold = false;
    const held: { live?: (response: Response) => void } = {};
    const state = lateServe((url, init) => {
      const method = init?.method ?? 'GET';
      if (hold && url === '/api/pilot/session-scripts/runs' && method === 'GET' && !held.live) return new Promise<Response>((resolve) => { held.live = resolve; });
      if (hold && url.endsWith('/timer')) return new Promise<Response>(() => {});
      // Session 2's own finish.
      if (url.includes('/runs/ssrun_2') && method === 'PATCH') {
        const own = jsonResponse({ run: plainRun({ run_id: 'ssrun_2', run_state: 'completed', ended_at: '2026-11-19T23:30:00.000Z' }) });
        return Object.assign(own, { clone: () => own });
      }
      return null;
    });
    await finishSession1AnswerLost();
    hold = true;
    await act(async () => { void (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    expect(held.live).toBeTruthy();
    // The kept finish is sent again and lands: session 1 was the one on the screen.
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(state.sends).toBe(2);
    expect(screen.getByText(THIS_LINE)).toBeInTheDocument();
    expect(screen.queryByText('End session...')).toBeNull();
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    return async (run) => {
      await act(async () => { held.live!(jsonResponse({ run })); await jest.advanceTimersByTimeAsync(0); });
    };
  }

  // Reviewer on 5556e84: "This session was recorded ..." must not sit above another session's
  // console. When the re-check then finds session 2 (started elsewhere), with no start here, session
  // 1's line and lines become an earlier session's above session 2's console, until the next start.
  test('session 1\'s own settle, then the re-check finds session 2: session 1\'s line and lines move above session 2\'s console as an earlier session\'s', async () => {
    const release = await ownSettleThenRecheck();
    await release(plainRun({ run_id: 'ssrun_2' }));
    expectSession2UnderSession1sLines();
    expect(screen.queryByText(THIS_LINE)).toBeNull();
    // Session 2 is finished here: its own line, with session 1's above it until the next start.
    await act(async () => { fireEvent.click(screen.getByText('End session...')); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); await jest.advanceTimersByTimeAsync(100); });
    expect(screen.getByText(THIS_LINE)).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
    const next = screen.getByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(next); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText(THIS_LINE)).toBeNull();
  });

  test('session 1\'s own settle, and the re-check finds it gone: its line and lines stay as this session\'s', async () => {
    const release = await ownSettleThenRecheck();
    await release(null);
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(screen.getByText(THIS_LINE)).toBeInTheDocument();
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    expect(screen.queryByText(/no longer live on the server/)).toBeNull();
  });

  test('a drop of the kept saves after session 1\'s own settle: when session 2 then shows, session 1\'s lines never come back, and no "This session" line sits above it', async () => {
    const release = await ownSettleThenRecheck();
    act(() => { resetSaveQueueForTests(); });
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    await release(plainRun({ run_id: 'ssrun_2' }));
    expect(screen.getByText('End session...')).toBeInTheDocument();
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText(/This session was recorded/)).toBeNull();
  });

  // Reviewer on e3a0183d: once the line has moved (or the same session is shown again), a re-check
  // that finds none says so as before: it is not this screen's settled session any more.
  test('session 1\'s line moved above session 2, then a re-check finds none live: session 2\'s console goes, and the screen says so', async () => {
    const release = await ownSettleThenRecheck();
    await release(plainRun({ run_id: 'ssrun_2' }));
    expectSession2UnderSession1sLines();
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole('button', { name: 'Pause session' })).toBeNull();
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(EARLIER_LINE);
  });

  test('session 1\'s own settle, then a late answer still has session 1 live, then a re-check finds none: the screen says it is gone', async () => {
    const release = await ownSettleThenRecheck();
    await release(plainRun());
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole('button', { name: 'Pause session' })).toBeNull();
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    expect(screen.queryByText(THIS_LINE)).toBeNull();
  });

  test('a drop while the kept finish\'s answer is being read: no member\'s name reaches the screen', async () => {
    let patches = 0;
    const body = {
      run: settledRun({ run_state: 'completed' }), replayed: true,
      contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-3', reason: 'not_marked_present' }] },
      medical_restriction_notes: [],
    };
    const read: { release?: () => void } = {};
    lateServe((url, init) => {
      if (url.includes('/runs/ssrun_1') && init?.method === 'PATCH') {
        patches += 1;
        if (patches === 1) return null;
        const copy = jsonResponse(body);
        return { ok: true, status: 200, json: () => new Promise((resolve) => { read.release = () => resolve(body); }), clone: () => copy } as unknown as Response;
      }
      return null;
    });
    await finishSession1AnswerLost();
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(patches).toBe(2);
    expect(read.release).toBeDefined();
    // A sign-out on the tablet drops the kept saves while the answer's body is still being read.
    act(() => { resetSaveQueueForTests(); });
    await act(async () => { read.release!(); await jest.advanceTimersByTimeAsync(0); });
    // The settle itself lands: this session's line, with no member's line under it.
    expect(screen.getByText(THIS_LINE)).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText(/Cy Marsh/)).toBeNull();
  });

  test('two earlier sessions that land while a later one is live each keep their own line, in the order they landed', async () => {
    let ended2 = false;
    let finishes2 = 0;
    const state = lateServe((url, init) => {
      // The round clock finds each ended session replaced: ssrun_2, then ssrun_3, taken in place.
      if (url.endsWith('/runs/ssrun_1/timer') && state.liveNow === null && !ended2) {
        state.liveNow = plainRun({ run_id: 'ssrun_2' });
        return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      }
      if (url.endsWith('/runs/ssrun_2/timer') && ended2 && state.liveNow === null) {
        state.liveNow = plainRun({ run_id: 'ssrun_3' });
        return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      }
      // Session 2's finish: the first answer is lost, the resend's lands.
      if (url.includes('/runs/ssrun_2') && init?.method === 'PATCH') {
        finishes2 += 1;
        if (finishes2 === 1) { ended2 = true; state.liveNow = null; throw new TypeError('Failed to fetch'); }
        const own = jsonResponse({ run: plainRun({ run_id: 'ssrun_2', run_state: 'abandoned', ended_at: '2026-11-19T23:30:00.000Z' }) });
        return Object.assign(own, { clone: () => own });
      }
      return null;
    });
    await finishSession1AnswerLost();
    await act(async () => { await jest.advanceTimersByTimeAsync(10_500); });
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' }));
    await act(async () => { await jest.advanceTimersByTimeAsync(6_000); });
    expect(state.sends).toBe(2);
    expect(screen.getAllByTestId('earlier-settled')).toHaveLength(1);
    // Session 2 is finished here as abandoned (the End panel left open from session 1's finish is
    // closed first), and that answer is lost too.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' })); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(screen.getByText('End session...')); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as abandoned' })); await jest.advanceTimersByTimeAsync(0); });
    expect(finishes2).toBe(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(finishes2).toBe(2);
    expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_3' }));
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    const cards = screen.getAllByTestId('earlier-settled');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent(EARLIER_LINE);
    expect(cards[1]).toHaveTextContent('An earlier session was recorded as abandoned. It is settled and can no longer be changed from this screen.');
    // Session 1's lines stay under its own line.
    expect(within(screen.getByTestId('contact-levels-outcome')).getByTestId('contact-levels-not-marked')).toHaveTextContent('Cy Marsh');
    expect(cards[0].compareDocumentPosition(screen.getByTestId('contact-levels-outcome')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cards[1].compareDocumentPosition(screen.getByTestId('contact-levels-outcome')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  test('an earlier session recorded as abandoned says so; its lines stay when session 2 goes, and a start that is refused takes them away', async () => {
    let refuseStart = false;
    const state = lateServe((url, init) => (refuseStart && url === '/api/pilot/session-scripts/runs' && init?.method === 'POST'
      ? jsonResponse({ error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' }, false, 409)
      : null));
    await finishSession1AnswerLost('Record as abandoned');
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    const start = await screen.findByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(start); await jest.advanceTimersByTimeAsync(0); });
    await act(async () => { await jest.advanceTimersByTimeAsync(16_000); });
    expect(state.sends).toBe(2);
    expect(screen.getByText('End session...')).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toHaveTextContent(
      'An earlier session was recorded as abandoned. It is settled and can no longer be changed from this screen.',
    );
    // Session 2 ends elsewhere and Gym TVs finds none live: the console goes, the earlier lines stay.
    state.liveNow = null;
    await act(async () => { await (tvPanel.props?.onRunStale as () => Promise<void>)(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/no longer live on the server/)).toBeInTheDocument();
    expect(screen.getByTestId('earlier-settled')).toBeInTheDocument();
    expect(screen.getByTestId('contact-levels-outcome')).toBeInTheDocument();
    // The next start takes them away even when it is refused, as it takes this session's.
    refuseStart = true;
    const again = await screen.findByRole('button', { name: 'Start' });
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    await act(async () => { fireEvent.click(again); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('alert')).toHaveTextContent('Another live session is already running this class.');
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
  });

  test('a session the console takes over in place, then finished here, is this screen\'s own settle: the console goes', async () => {
    let liveNow: unknown = plainRun();
    serve({
      live: () => jsonResponse({ run: liveNow }),
      athletes: () => jsonResponse(MARKED),
      patch: (body) => jsonResponse({ run: { ...settledRun(body), run_id: 'ssrun_2' } }),
    });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // A here tap refused as no longer live: the console asks what is live and takes ssrun_2 in place.
      if (String(input).endsWith('/runs/ssrun_1/athletes') && init?.method === 'POST') {
        liveNow = plainRun({ run_id: 'ssrun_2' });
        return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await open();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Here Ada Reyes' })); });
    await waitFor(() => expect(tvPanel.props?.liveRun).toEqual(expect.objectContaining({ run_id: 'ssrun_2' })));

    await act(async () => { fireEvent.click(screen.getByText('End session...')); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); });
    expect(await screen.findByText('This session was recorded as completed. It is settled and can no longer be changed from this screen.')).toBeInTheDocument();
    expect(screen.queryByText('End session...')).toBeNull();
    expect(screen.queryByTestId('earlier-settled')).toBeNull();
  });
});

test('when Gym TVs acts, the console reads the TVs again (Q10 = A: no timer)', async () => {
  const { fetchMock } = serve({
    live: () => jsonResponse({ run: plainRun() }),
    tvs: () => jsonResponse({ tvs: [{ tv_id: 'tv-1', tv_name: 'Ring TV', status: 'paired', current_run_id: null }] }),
  });
  await open();
  expect(await screen.findByText('Not on a TV')).toBeInTheDocument();
  const before = tvReads(fetchMock).length;

  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/pilot/gym-tvs')) {
      return jsonResponse({ tvs: [{ tv_id: 'tv-1', tv_name: 'Ring TV', status: 'paired', current_run_id: 'ssrun_1' }] });
    }
    return fetchMock(input, init);
  }) as unknown as typeof fetch;
  await act(async () => {
    (tvPanel.props?.onTvsChanged as () => void)();
  });

  expect(await screen.findByText('ON Ring TV')).toBeInTheDocument();
  expect(before).toBe(1);
});

describe('the pain list on the class screen (lane U2-6b-2)', () => {
  const live = () => jsonResponse({ run: plainRun() });
  const tile = () => within(screen.getByRole('region', { name: 'Athlete pain reports' }));

  test('while a session is live: the list under the console, and it and the tile count one read', async () => {
    const { fetchMock } = serve({
      live,
      pain: () => jsonResponse({ ...PAIN_EMPTY, painReports: [painRow('n1', 'Casey R.'), painRow('n2', 'Jordan P.')] }),
    });
    await open();

    expect(await screen.findByRole('heading', { name: 'Athlete Pain Reports' })).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^2$/);
    // One read, with limit=50, for both.
    expect(painReads(fetchMock).map(([url]) => String(url))).toEqual(['/api/pilot/coach/pain-reports?limit=50&notes=none']);
    // No floor board here: the link to record what was done is the panel's.
    expect(screen.getByRole('link', { name: 'Record What You Did' })).toHaveAttribute('href', '/coach/decision-loop');
  });

  // DR-25 (PR 3 reviewers A and B; Jason's Q11, OD-2026-11-23-006, "A: Keep them off"; the
  // reopened lane's R2): the floor tablet asks for its pain read without notes, draws no note and
  // no review control, and a row that arrives with a note anyway is not drawn.
  test('the floor tablet asks for no notes, shows no note or Mark reviewed, and does not draw a row that carries one', async () => {
    const { fetchMock } = serve({
      live,
      pain: () => jsonResponse({
        ...PAIN_EMPTY,
        painReports: [
          painRow('n1', 'Casey R.'),
          { ...painRow('n2', 'Jordan P.'), note: 'My coach hits me', noteAdminOnly: true },
        ],
      }),
    });
    await open();

    expect(await screen.findAllByRole('article')).toHaveLength(1);
    expect(painReads(fetchMock).map(([url]) => String(url))[0]).toBe('/api/pilot/coach/pain-reports?limit=50&notes=none');
    expect(screen.queryByText('My coach hits me')).toBeNull();
    expect(screen.queryByText("Athlete's note")).toBeNull();
    expect(screen.queryByText("Only admins see this note. A coach's review does not cover it.")).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
    // The row it could not draw says so, never a quiet short list.
    expect(screen.getByText(/Pain reports may exist that are not shown here\./)).toBeInTheDocument();
  });

  test.each([
    ['a server error', 500],
    ['a refusal', 403],
  ])('%s: the tile says "?" and the list says it could not load, never "no athlete reported pain"', async (_label, status) => {
    serve({ live, pain: () => jsonResponse({ error: 'no' }, false, status) });
    await open();

    expect(await screen.findByText(/Pain reports may exist that are not shown here\./)).toBeInTheDocument();
    expect(screen.queryByText(/No athlete on your roster has reported pain/)).toBeNull();
    expect(tile().getByText('Pain reports: not checked').previousSibling).toHaveTextContent(/^\?$/);
  });

  test('Refresh reads the one feed again, and the tile and the list move together', async () => {
    let rows = [painRow('n1', 'Casey R.')];
    const { fetchMock } = serve({ live, pain: () => jsonResponse({ ...PAIN_EMPTY, painReports: rows }) });
    await open();
    expect(await screen.findAllByRole('article')).toHaveLength(1);
    expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^1$/);

    rows = [painRow('n1', 'Casey R.'), painRow('n2', 'Jordan P.'), painRow('n3', 'Fixture Athlete')];
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh athlete pain reports' }));
    });
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3));
    expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^3$/);
    expect(painReads(fetchMock)).toHaveLength(2);
  });

  test('the one read refreshes every two minutes, keeping the list on screen; the tile makes no read of its own', async () => {
    jest.useFakeTimers();
    try {
      const answers: Array<() => Response | Promise<Response>> = [
        () => jsonResponse({ ...PAIN_EMPTY, painReports: [painRow('n1', 'Casey R.'), painRow('n2', 'Jordan P.')] }),
      ];
      let held: (response: Response) => void = () => undefined;
      const { fetchMock } = serve({ live, pain: () => (answers.shift() ?? (() => new Promise<Response>((resolve) => {
        held = resolve;
      })))() });
      const flush = async () => {
        await act(async () => {
          for (let i = 0; i < 5; i += 1) await Promise.resolve();
        });
      };
      await open();
      await flush();
      expect(painReads(fetchMock)).toHaveLength(1);
      expect(screen.getAllByRole('article')).toHaveLength(2);
      await act(async () => {
        jest.advanceTimersByTime(120_000);
      });
      await flush();
      expect(painReads(fetchMock)).toHaveLength(2);
      // While the timed read is out, the list stays as last read and does not say it is checking;
      // the tile shows the same answer.
      expect(screen.getAllByRole('article')).toHaveLength(2);
      expect(screen.queryByText('Checking for athlete pain reports...')).toBeNull();
      expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^2$/);
      await act(async () => {
        held(jsonResponse({ ...PAIN_EMPTY, painReports: [painRow('n1', 'Casey R.')] }));
      });
      await flush();
      expect(screen.getAllByRole('article')).toHaveLength(1);
      expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^1$/);
    } finally {
      jest.useRealTimers();
    }
  });

  test('the order is the console, Gym TVs, then the pain list (QH = B); its line says two minutes (QJ = B)', async () => {
    serve({ live });
    await open();
    const list = await screen.findByRole('heading', { name: 'Athlete Pain Reports' });
    const tvs = screen.getByLabelText('Gym TVs (marker)');
    // Gym TVs comes before the list in the page.
    expect(tvs.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await screen.findByText(/A report appears here within two minutes of an athlete sending it\./)).toBeInTheDocument();
    // The two minutes are the read's real pace.
    expect(COACH_TILES_REFRESH_MS).toBe(120_000);
  });

  test('a row the list cannot draw is skipped: the console stays, and the tile counts the feed\'s rows', async () => {
    serve({ live, pain: () => jsonResponse({ ...PAIN_EMPTY, painReports: [painRow('n1', 'Casey R.'), null] }) });
    await open();
    expect(await screen.findAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Plain session' })).toBeInTheDocument();
    expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^2$/);
    expect(screen.getByText(/Pain reports may exist that are not shown here\./)).toBeInTheDocument();
  });

  test('when no row can be drawn, the tile counts it and the list says reports may not be shown, never "none"', async () => {
    serve({ live, pain: () => jsonResponse({ ...PAIN_EMPTY, painReports: [null] }) });
    await open();
    expect(await screen.findByText(/Pain reports may exist that are not shown here\./)).toBeInTheDocument();
    expect(screen.queryByText(/No athlete on your roster has reported pain/)).toBeNull();
    expect(tile().getByText('Pain reports, last 7 days').previousSibling).toHaveTextContent(/^1$/);
  });

  test('with no live session the pain feed is not read and no list shows', async () => {
    const { fetchMock } = serve({ classes: [YOUTH] });
    await open();
    expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(painReads(fetchMock)).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Athlete Pain Reports' })).toBeNull();
  });
});

// SP-4a of lane W4-5 (OW27-29 A, "Class keeps the plan; Start runs it"; App Overwatch 7215533652 on
// #2189): Start runs the chosen class's plan, as the newest version the server resolved it to.
describe('a class with a plan (SP-4a)', () => {
  const plan = (overrides: Record<string, unknown> = {}) => ({ script_id: 'scr-youth-v2', name: 'Footwork night', retired: false, has_blocks: true, ...overrides });
  const ANY_PLAN_LINE = /This class runs the plan|This class's plan/;
  // The route's own words for this refusal (app/api/pilot/session-scripts/runs/route.ts).
  const SUPERSEDED_WORDS = 'This plan has been replaced by a newer version, so no session was started. Reload the list and start the current version.';

  async function pressStart() {
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).not.toBeDisabled());
    await act(async () => {
      fireEvent.click(start);
    });
  }

  test('one line names the plan, and the one Start asks for the class\'s plan, which the server resolves', async () => {
    const { posts } = serve({
      classes: [{ ...YOUTH, plan: plan() }],
      start: () => jsonResponse({ run: plainRun({ class_id: 'class-youth', script_id: 'scr-youth-v2', script_version: 2 }), class_plan: plan() }),
    });
    await open();

    expect(await screen.findByText('This class runs the plan: Footwork night.')).toBeInTheDocument();
    expect(screen.getAllByText(ANY_PLAN_LINE)).toHaveLength(1);
    // One Start: no second "start without the plan" button (accepted with Overwatch 7215533652).
    expect(screen.getAllByRole('button', { name: /start/i })).toHaveLength(1);
    await pressStart();
    // No plan id from this screen's list: the server resolves the class's plan at the start.
    expect(posts).toEqual([{ class_id: 'class-youth', class_plan: true }]);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    // What started is what the line said, so nothing more is said.
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
  });

  test.each([
    ['retired (Q2)', { retired: true }, "This class's plan, Footwork night, is retired, so this session starts without it."],
    ['with no blocks (Q3)', { has_blocks: false }, "This class's plan, Footwork night, has no blocks yet, so this session starts without it."],
    ['retired and with no blocks', { retired: true, has_blocks: false }, "This class's plan, Footwork night, is retired, so this session starts without it."],
  ])('a plan %s: the line says so, and Start sends the class without the plan', async (_label, overrides, words) => {
    const { posts } = serve({
      classes: [{ ...YOUTH, plan: plan(overrides) }],
      start: () => jsonResponse({ run: plainRun({ class_id: 'class-youth' }), class_plan: plan(overrides) }),
    });
    await open();

    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getAllByText(ANY_PLAN_LINE)).toHaveLength(1);
    await pressStart();
    expect(posts).toEqual([{ class_id: 'class-youth', class_plan: true }]);
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
  });

  // Codex P1 on #2241 (finding 4723993483): the plan is resolved when Start is committed, so a
  // change made while the screen stayed open is what starts, and the screen says what started.
  test.each([
    ['retired before Start', {}, { retired: true }, "This class's plan, Footwork night, is retired, so this session starts without it."],
    ['emptied before Start', {}, { has_blocks: false }, "This class's plan, Footwork night, has no blocks yet, so this session starts without it."],
    ['brought back before Start', { retired: true }, {}, 'This class runs the plan: Footwork night.'],
    ['given its first blocks before Start', { has_blocks: false }, {}, 'This class runs the plan: Footwork night.'],
  ])('a plan %s: what the server resolved starts, and the screen says it', async (_label, listed, resolved, words) => {
    const runs = classPlanStart({ plan: plan(resolved) }).scriptId !== null;
    serve({
      classes: [{ ...YOUTH, plan: plan(listed) }],
      // The run the server starts matches what it resolved: the plan's newest version, or plain.
      start: () => jsonResponse({
        run: plainRun({ class_id: 'class-youth', ...(runs ? { script_id: 'scr-youth-v2', script_version: 2 } : {}) }),
        class_plan: plan(resolved),
      }),
    });
    await open();
    // The status region the words will arrive in is on the page before the start (reviewer Q on #2259).
    const regions = new Set(screen.getAllByRole('status'));
    expect(await screen.findByText(classPlanStart({ plan: plan(listed) }).line ?? '')).toBeInTheDocument();
    await pressStart();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    const said = await screen.findByText(words);
    const region = said.closest('[role="status"]');
    expect(region).not.toBeNull();
    expect(regions.has(region as HTMLElement)).toBe(true);
  });

  test('what started is said for the class it started with: untied afterwards, the words go', async () => {
    serve({
      classes: [{ ...YOUTH, plan: plan() }],
      start: () => jsonResponse({ run: plainRun({ class_id: 'class-youth' }), class_plan: plan({ retired: true }) }),
      patch: () => jsonResponse({ class_id: null }),
    });
    await open();
    expect(await screen.findByText('This class runs the plan: Footwork night.')).toBeInTheDocument();
    await pressStart();
    const words = "This class's plan, Footwork night, is retired, so this session starts without it.";
    expect(await screen.findByText(words)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Untie from the class' }));
    });

    await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  });

  test('the line follows the choice: none for a class with no plan or for open gym, and neither sends a plan', async () => {
    const { posts } = serve({ classes: [{ ...YOUTH, plan: plan() }, { ...ADULT, plan: null }], start: () => jsonResponse({ run: plainRun() }) });
    await open();
    expect(await screen.findByText('This class runs the plan: Footwork night.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Adult boxing/ }));
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'No class (open gym)' }));
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
    await pressStart();
    expect(posts).toEqual([{}]);
  });

  test('while the coach has not chosen (two classes under way), no line shows', async () => {
    serve({ classes: [{ ...YOUTH, plan: plan() }, { ...YOUTH, class_id: 'class-youth-2', title: 'Youth sparring', plan: plan({ name: 'Sparring night' }) }] });
    await open();
    expect(await screen.findByText('Choose the class, or No class, to start.')).toBeInTheDocument();
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Youth sparring/ }));
    expect(screen.getByText('This class runs the plan: Sparring night.')).toBeInTheDocument();
  });

  /** Today's classes as two reads: the first answer, then a second held until released. */
  function twoReads(first: unknown[], second: unknown[]) {
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>((settle) => { release = settle; });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('classes=today')) {
        reads += 1;
        if (reads === 1) return jsonResponse({ classes: first });
        await held;
        return jsonResponse({ classes: second });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    return { reads: () => reads, release };
  }

  test('replaced between the read and Start (409): its words, one POST, today\'s classes read again, and the coach chooses again before the next press starts the newest', async () => {
    const v1 = { ...YOUTH, plan: plan({ script_id: 'scr-youth-v1' }) };
    const v2 = { ...YOUTH, plan: plan({ script_id: 'scr-youth-v2', name: 'Footwork night, revised' }) };
    let starts = 0;
    const { posts } = serve({
      start: () => (++starts === 1
        ? jsonResponse({ error: 'SESSION_SCRIPT_SUPERSEDED', message: SUPERSEDED_WORDS }, false, 409)
        : jsonResponse({ run: plainRun({ class_id: 'class-youth', script_id: 'scr-youth-v2', script_version: 2 }), class_plan: v2.plan })),
    });
    const list = twoReads([v1], [v2]);
    await open();
    expect(await screen.findByText('This class runs the plan: Footwork night.')).toBeInTheDocument();

    await pressStart();
    expect(await screen.findByRole('alert')).toHaveTextContent(SUPERSEDED_WORDS);
    expect(posts).toEqual([{ class_id: 'class-youth', class_plan: true }]);
    // While today's classes are read again, Start is off.
    expect(list.reads()).toBe(2);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();

    await act(async () => {
      list.release();
    });
    // Nothing is chosen for the coach: the one class under way is not taken as the choice.
    expect(await screen.findByText('Choose the class, or No class, to start.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Youth boxing/ })).not.toBeChecked();
    expect(screen.queryByText(ANY_PLAN_LINE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(SUPERSEDED_WORDS);

    fireEvent.click(screen.getByRole('radio', { name: /Youth boxing/ }));
    expect(await screen.findByText('This class runs the plan: Footwork night, revised.')).toBeInTheDocument();
    await pressStart();
    expect(posts).toEqual([
      { class_id: 'class-youth', class_plan: true },
      { class_id: 'class-youth', class_plan: true },
    ]);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  test('a 409 on a class chosen by hand never hands the next press to the class under way (reviewers N and O)', async () => {
    const youth = { ...YOUTH, plan: plan({ script_id: 'scr-youth', name: 'Youth plan' }) };
    const adultV1 = { ...ADULT, plan: plan({ script_id: 'scr-adult-v1', name: 'Adult plan' }) };
    const adultV2 = { ...ADULT, plan: plan({ script_id: 'scr-adult-v2', name: 'Adult plan, revised' }) };
    let starts = 0;
    const { posts } = serve({
      start: (body) => (++starts === 1
        ? jsonResponse({ error: 'SESSION_SCRIPT_SUPERSEDED', message: SUPERSEDED_WORDS }, false, 409)
        : jsonResponse({ run: plainRun({ class_id: String(body.class_id), script_id: 'scr-adult-v2' }), class_plan: adultV2.plan })),
    });
    const list = twoReads([youth, adultV1], [youth, adultV2]);
    await open();
    expect(await screen.findByText('This class runs the plan: Youth plan.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Adult boxing/ }));
    expect(await screen.findByText('This class runs the plan: Adult plan.')).toBeInTheDocument();

    await pressStart();
    await act(async () => {
      list.release();
    });
    expect(await screen.findByText('Choose the class, or No class, to start.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Youth boxing/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: /Adult boxing/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Adult boxing/ }));
    expect(await screen.findByText('This class runs the plan: Adult plan, revised.')).toBeInTheDocument();
    await pressStart();
    expect(posts).toEqual([
      { class_id: 'class-adult', class_plan: true },
      { class_id: 'class-adult', class_plan: true },
    ]);
  });

  test('?class= naming a class with a plan: the line names that plan, and Start sends it with that class', async () => {
    search = new URLSearchParams('class=class-adult');
    const { posts } = serve({
      classes: [{ ...YOUTH, plan: plan({ script_id: 'scr-youth', name: 'Youth plan' }) }, { ...ADULT, plan: plan({ script_id: 'scr-adult', name: 'Adult plan' }) }],
      start: () => jsonResponse({ run: plainRun({ class_id: 'class-adult', script_id: 'scr-adult' }), class_plan: plan({ script_id: 'scr-adult', name: 'Adult plan' }) }),
    });
    await open();
    expect(await screen.findByText('This class runs the plan: Adult plan.')).toBeInTheDocument();
    expect(screen.queryByText('This class runs the plan: Youth plan.')).toBeNull();
    await pressStart();
    expect(posts).toEqual([{ class_id: 'class-adult', class_plan: true }]);
  });

  test('the plan line arrives in a status region already on the screen, so it is announced when it appears', async () => {
    serve({ classes: [YOUTH, { ...ADULT, plan: plan({ script_id: 'scr-adult', name: 'Adult plan' }) }] });
    await open();
    const section = await screen.findByRole('region', { name: 'Start a session' });
    await waitFor(() => expect(screen.getByRole('radio', { name: /Youth boxing/ })).toBeChecked());
    const region = section.querySelector(':scope > [role="status"]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole('radio', { name: /Adult boxing/ }));

    expect(await screen.findByText('This class runs the plan: Adult plan.')).toBeInTheDocument();
    expect(region).toHaveTextContent('This class runs the plan: Adult plan.');
  });
});

// FLOOR-1 (27D-F5; Q2 A on #2644): after a reload or a return, the last finish's answer is read back
// from what is stored and shown as a fresh finish shows it, until the next start.
describe('the finish answer after a reload', () => {
  const STORED_NOTE = {
    key: 'no_current_physical', athlete_id: 'ath-2', text: 'No current physical on file: test text.',
    sources: ['EXT-USAMB-PHYS'], lines: [], display: 'full', event_id: '33333333-3333-4333-8333-333333333333',
  };
  const FINISH = {
    run_id: 'ssrun_9',
    run_state: 'abandoned',
    ended_at: '2026-11-19T23:00:00.000Z',
    contact_levels: {
      state: 'saved',
      saved: [{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }],
      // Stored reasons only: P22's words are not kept, so the reload does not re-word them.
      not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION' }],
    },
    medical_restriction_notes: [],
    app_notes: { notes: [STORED_NOTE], unchecked: [] },
    names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' },
  };

  test('no session live: the line with when it ended, the member held back and the note with Seen, from what is stored', async () => {
    const { fetchMock } = serve({ finish: () => jsonResponse({ finish: FINISH }) });
    await open();
    const line = await screen.findByText(/^This session was recorded as abandoned when it ended on .+\. It is settled and can no longer be changed from this screen\.$/);
    const outcome = screen.getByTestId('contact-levels-outcome');
    expect(line.compareDocumentPosition(outcome) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(outcome).getByTestId('contact-levels-member-not-saved')).toHaveTextContent('No contact level was saved for Ada Reyes.');
    expect(within(outcome).queryByTestId('contact-levels-p22')).toBeNull();
    expect(within(outcome).getByTestId('app-note-no_current_physical')).toHaveTextContent('About Ben Ortiz.');
    expect(within(outcome).getByRole('button', { name: 'Seen' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('finish_answer=latest'))).toHaveLength(1);
  });

  test('a note already marked seen comes back as seen, with no tap to make again', async () => {
    serve({ finish: () => jsonResponse({ finish: { ...FINISH, app_notes: { notes: [{ ...STORED_NOTE, seen_at: '2026-11-19T23:05:00.000000Z' }], unchecked: [] } } }) });
    await open();
    const card = await screen.findByTestId('app-note-no_current_physical');
    expect(card.textContent).toMatch(/Seen .+\./);
    expect(within(card).queryByRole('button', { name: 'Seen' })).toBeNull();
  });

  test('notes that could not be read are said so, never "no notes"', async () => {
    serve({ finish: () => jsonResponse({ finish: { ...FINISH, app_notes: null } }) });
    await open();
    expect(await screen.findByTestId('app-notes-not-checked')).toHaveTextContent('That does not mean there are none.');
  });

  test('it goes at the next start, as a fresh answer does', async () => {
    serve({ finish: () => jsonResponse({ finish: FINISH }), start: () => jsonResponse({ run: plainRun({ run_id: 'ssrun_10' }) }) });
    await open();
    await screen.findByTestId('contact-levels-outcome');
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).not.toBeDisabled());
    await act(async () => { fireEvent.click(start); });
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText(/recorded as abandoned/)).toBeNull();
  });

  // LIVESESS-1 PR b (31A-F2): with no session live there is no console, so the class screen starts the
  // save queue's sign-out watch itself; a sign-in or sign-out from another tab takes the lines off.
  test('no session live: someone signing in from another tab takes the lines, with the names, off this tab', async () => {
    resetSaveQueueForTests();
    window.localStorage.clear();
    createPersistentRoleSession('coach');
    serve({ finish: () => jsonResponse({ finish: FINISH }) });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/pilot/auth/session')
      ? jsonResponse({ authenticated: true, account_id: 'acct_coach_1' })
      : base(input, init))) as unknown as typeof fetch;
    await open();
    await screen.findByTestId('contact-levels-outcome');
    expect(document.body.textContent).toContain('Ada Reyes');
    // Another tab of this browser signs someone in: the device's sign-in mark changes.
    await act(async () => {
      writeGymTabletSignedOutAt(Date.now());
      window.dispatchEvent(new StorageEvent('storage'));
    });
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(document.body.textContent).not.toContain('Ada Reyes');
    expect(document.body.textContent).not.toContain('Ben Ortiz');
    act(() => { resetSaveQueueForTests(); });
  });

  // Reviewer A on #2709, finding 1: the queue's first check of who is signed in could not answer, so its
  // watch is not armed; the screen watches the device's mark and the role session itself.
  test.each([
    ['someone signs in from another tab', async () => {
      writeGymTabletSignedOutAt(Date.now());
      window.dispatchEvent(new StorageEvent('storage'));
    }],
    ['this tab signs out', async () => {
      clearRoleSession();
    }],
  ])('the first check of who is signed in could not answer, then %s: the lines, with the names, go', async (_what, happen) => {
    resetSaveQueueForTests();
    window.localStorage.clear();
    createPersistentRoleSession('coach');
    serve({ finish: () => jsonResponse({ finish: FINISH }) });
    const base = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/api/pilot/auth/session')
      ? jsonResponse({}, false, 503)
      : base(input, init))) as unknown as typeof fetch;
    await open();
    await screen.findByTestId('contact-levels-outcome');
    expect(document.body.textContent).toContain('Ada Reyes');
    await act(async () => { await happen(); });
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(document.body.textContent).not.toContain('Ada Reyes');
    expect(document.body.textContent).not.toContain('Ben Ortiz');
    act(() => { resetSaveQueueForTests(); });
  });

  test('a session live: nothing of the last finish is asked for or shown', async () => {
    const { fetchMock } = serve({ live: () => jsonResponse({ run: plainRun() }), finish: () => jsonResponse({ finish: FINISH }) });
    await open();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('finish_answer=latest'))).toHaveLength(0);
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
  });

  test.each([
    ['nothing stored', () => jsonResponse({ finish: null })],
    ['a failed read', () => jsonResponse({ error: 'boom' }, false, 500)],
    ['an answer of another shape', () => jsonResponse({ finish: { run_id: 'ssrun_9', run_state: 'in_progress' } })],
  ])('%s: nothing more than today, never "no notes"', async (_label, finish) => {
    serve({ finish });
    await open();
    expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-outcome')).toBeNull();
    expect(screen.queryByText(/recorded as/)).toBeNull();
  });
});

// SHADOW-JOIN-1 (audit SIA-18): a second coach joins a colleague's window from this screen.
test('with no live session the open behaviour windows are offered, nothing is read until asked, and a cleared session takes the names off', async () => {
  createPersistentRoleSession('coach');
  const { fetchMock } = serve();
  const served = fetchMock.getMockImplementation() as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (input, init) => (String(input).includes('behaviour-windows?open=gym')
    ? jsonResponse({ ok: true, windows: [{ athlete_id: 'ath-1', athlete_name: 'Ada Reyes' }] })
    : served(input, init)));
  render(<CoachClassPage />);
  const show = await screen.findByRole('button', { name: 'Show open windows' });
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('behaviour-windows'))).toEqual([]);
  await act(async () => { fireEvent.click(show); });
  expect(screen.getByRole('button', { name: 'Join on Ada Reyes' })).toBeInTheDocument();
  act(() => { clearRoleSession(); });
  expect(screen.queryByRole('button', { name: /Ada Reyes/ })).toBeNull();
});

test('beside a live session there is no open-windows block: the athletes\' own panels list them', async () => {
  serve({ live: () => jsonResponse({ run: plainRun() }) });
  render(<CoachClassPage />);
  await screen.findByRole('region', { name: 'Gym TVs (marker)' });
  expect(screen.queryByRole('button', { name: 'Show open windows' })).toBeNull();
});
