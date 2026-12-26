/**
 * @jest-environment jsdom
 */

import { StrictMode, type ReactElement } from 'react';
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import SessionScriptLiveDelivery, { EARLIER_SESSION_NOTES_WORDS, FINISH_FIELDS_LOCKED, NOTES_KEPT_OFF_PAGE, OLDER_NOTES_HELD_WORDS, OLDER_NOTES_WORDS, RUN_GONE, RUN_LOGS_UNREAD, RUN_NOT_LIVE_CLOSE_UNREAD, RUN_NOT_LIVE_TAPS, RUN_NOT_LIVE_TYPED } from './SessionScriptLiveDelivery';
import SaveQueueNotice, { FAILED_WORDS, UNKNOWN_WORDS, WAITING_WORDS } from './SaveQueueNotice';
import { unknownOffPage } from './SessionRunClass';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { SIGNED_OUT_KEY, writeGymTabletSignedOutAt } from '@/src/lib/gymTabletMark';
import { saveQueueAccountConfirmed, prepareSaveQueue, RESEND_MS, KEEP_WAIT_MS, keepSave, readSaveQueue, resetSaveQueueForTests, saveQueueGeneration, subscribeSaveQueue } from '@/src/lib/saveQueue';
import { keepFinishNotes, resetFinishNotesForTests } from '@/src/lib/finishNotesKept';
import type { LiveSessionScriptRun } from '@/src/server/pilot/sessionScriptRuns';
import { REQUIRES_FLOOR_VALIDATION_PROVENANCE } from '@/src/lib/drillFloorValidation';

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

// SP-14 (lane SP14): the real levels panel, with what each draw of it was given kept, so a test can
// see every render, including one an effect replaces before any tap could land in jsdom.
const mockLevelsPanelDraws: Array<{ marked: unknown; onChoices: unknown }> = [];
jest.mock('@/components/SessionContactLevels', () => {
  const actual = jest.requireActual('@/components/SessionContactLevels');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    __esModule: true,
    default: (props: { marked: unknown; onChoices: unknown }) => {
      mockLevelsPanelDraws.push({ marked: props.marked, onChoices: props.onChoices });
      return createElement(actual.default, props);
    },
  };
});


// RUNS-1 (26C-F2): with the plan on screen a finish carries the blocks left ticked. Since WEEKONE-1
// PR b they start as the blocks the session reached: the default run is on blk-2, so blk-1 and blk-2.
const ALL_BLOCKS = ['blk-1', 'blk-2', 'blk-3'];
const REACHED = ['blk-1', 'blk-2'];
function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400) {
  const response = { ok, status, json: async () => body, clone: () => response };
  return response as unknown as Response;
}

function liveRun(overrides: Partial<LiveSessionScriptRun> = {}): LiveSessionScriptRun {
  return {
    organization_id: 'org-1',
    run_id: 'ssrun_1',
    script_id: 'scr-friday',
    script_version: 3,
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
    current_block_id: 'blk-2',
    paused_at: null,
    paused_seconds: 0,
    show_on_wall: false,
    class_id: null,
    elapsed_seconds: 125,
    is_paused: false,
    ...overrides,
  };
}

function block(id: string, order: number, label: string, overrides: Record<string, unknown> = {}) {
  return {
    block_id: id,
    block_order: order,
    start_offset_min: (order - 1) * 10,
    end_offset_min: order * 10,
    block_label: label,
    what_to_say: null,
    what_to_explain: null,
    what_to_watch: null,
    what_to_fix: null,
    block_kind: 'drill_round',
    drill_id: null,
    scale_level: null,
    contact_level: 'none',
    ...overrides,
  };
}

function scriptDetail(overrides: Record<string, unknown> = {}) {
  return {
    script_id: 'scr-friday',
    name: 'Friday sparring',
    version: 3,
    discipline: 'boxing',
    theme: '',
    reset_protocol: '',
    coach_priorities: '',
    blocks: [
      block('blk-1', 1, 'Arrival and wraps'),
      block('blk-2', 2, 'Add slip and visual response', {
        what_to_say: 'Eyes on the chest, not the glove.',
        what_to_fix: null,
      }),
      block('blk-3', 3, 'Conditioning finish'),
    ],
    renderings: [],
    ...overrides,
  };
}

interface Handlers {
  detail?: () => Response | Promise<Response>;
  patch?: (body: Record<string, unknown>) => Response | Promise<Response>;
  runsGet?: (init?: RequestInit) => Response | Promise<Response>;
  athletes?: () => Response | Promise<Response>;
  protocols?: () => Response | Promise<Response>;
  /** GET /api/pilot/shadow/decisions?athleteId=: what a log may name as the decision behind it. */
  decisions?: (url: string) => Response | Promise<Response>;
  logPost?: (body: Record<string, unknown>) => Response | Promise<Response>;
  /** GET of the intervention ledger for one athlete (the before picture and the recovery read). */
  logGet?: () => Response | Promise<Response>;
  /** GET of this run's logs, the list in the log panel (LIVECLASS-1). Unset: none logged yet. */
  runLogGet?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  /** GET /runs?finished=true: the gym's finished sessions (the recovery read after a finish). */
  finishedGet?: () => Response | Promise<Response>;
  roster?: () => Response | Promise<Response>;
  readinessBoard?: () => Response | Promise<Response>;
  /** GET /runs/[runId]/athletes: who is marked here, and the gym's athletes (F-067). */
  presence?: () => Response | Promise<Response>;
  /** POST /runs/[runId]/athletes: a here tap. Unset, a POST gets the presence answer, as before. */
  presenceTap?: () => Response | Promise<Response>;
  /** GET /api/pilot/drill-library?drill_id=: the drill a block links (audit 2026-10-17 item 1). */
  drill?: (url: string) => Response | Promise<Response>;
  /** GET /api/pilot/gym-tvs: the TVs the status line reads (lane U2-6a). */
  tvs?: () => Response | Promise<Response>;
  /** POST /api/pilot/auth/session: who is signed in, for the kept-save queue (W4 item 7). Unset, it fails, so saves go today's way. */
  session?: () => Response | Promise<Response>;
}

const DEFAULT_LOG_ATHLETES = [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }];
const DEFAULT_LOG_PROTOCOLS = [
  { protocol_id: 'proto-1', title: 'Round-3 endurance block', version: 1, athlete_id: null, status: 'active' },
];

function mockFetch(handlers: Handlers = {}) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) {
      if (handlers.session) return handlers.session();
      throw new Error('No session check in this test: the queue does not keep saves');
    }
    if (url.includes('/api/pilot/coach/intervention-executions?session_run_id=')) {
      return handlers.runLogGet ? handlers.runLogGet(url, init) : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/coach/intervention-executions')) {
      if (init?.method !== 'POST') return handlers.logGet ? handlers.logGet() : jsonResponse({ items: [] });
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (handlers.logPost) return handlers.logPost(body);
      return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
    }
    if (url.includes('/api/pilot/shadow/decisions')) {
      return handlers.decisions ? handlers.decisions(url) : jsonResponse({ ok: true, decisions: [] });
    }
    if (url.includes('/api/pilot/athletes/list')) {
      return handlers.athletes ? handlers.athletes() : jsonResponse({ items: DEFAULT_LOG_ATHLETES });
    }
    if (url.includes('/api/pilot/profile/roster')) {
      return handlers.roster ? handlers.roster() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/coach/readiness-board')) {
      return handlers.readinessBoard ? handlers.readinessBoard() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/coach/intervention-protocols')) {
      return handlers.protocols ? handlers.protocols() : jsonResponse({ items: DEFAULT_LOG_PROTOCOLS });
    }
    // The round timer (WO-N1-03) has its own route and its own suite (roundTimerControls.test.tsx);
    // here it simply has no rounds set.
    if (url.endsWith('/timer')) {
      return jsonResponse({ timer: null });
    }
    // Who is here (F-067) has its own route and its own suite (sessionRunPresence.test.tsx); here
    // the default is a healthy read of a gym where nobody is marked yet.
    if (url.endsWith('/athletes')) {
      if (init?.method === 'POST' && handlers.presenceTap) return handlers.presenceTap();
      return handlers.presence ? handlers.presence() : jsonResponse({ present: [], gym: [] });
    }
    if (url.includes('/api/pilot/session-scripts/runs/')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (handlers.patch) return handlers.patch(body);
      throw new Error(`Unexpected PATCH: ${url}`);
    }
    if (url.includes('/api/pilot/session-scripts/runs?finished=true')) {
      if (handlers.finishedGet) return handlers.finishedGet();
      throw new Error(`Unexpected finished GET: ${url}`);
    }
    if (url.includes('/api/pilot/session-scripts/runs')) {
      if (handlers.runsGet) return handlers.runsGet(init);
      throw new Error(`Unexpected runs GET: ${url}`);
    }
    if (url.includes('/api/pilot/drill-library')) {
      return handlers.drill ? handlers.drill(url) : jsonResponse({ error: 'DRILL_NOT_FOUND' }, false, 404);
    }
    // The TV status line (lane U2-6a) reads the gym's TVs; by default the gym has none paired.
    if (url.includes('/api/pilot/gym-tvs')) {
      return handlers.tvs ? handlers.tvs() : jsonResponse({ tvs: [] });
    }
    if (url.includes('script_id=')) {
      return handlers.detail ? handlers.detail() : jsonResponse({ script: scriptDetail() });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

// The plan's blocks, in running order: every list item on the console except the top row's tiles.
// Under this suite's fetch mock the tiles' reads fail, and since lane U2-6b a failed pain read is
// a "?" tile (a list item), not a note, so a screen-wide list-item query would include it.
function blockItems(): HTMLElement[] {
  const tiles = screen.queryByRole('group', { name: 'The gym at a glance' });
  return screen.queryAllByRole('listitem').filter((item) => !tiles?.contains(item));
}

function patchBodies(fetchMock: jest.Mock): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((call) => String(call[0]).includes('/api/pilot/session-scripts/runs/') && !String(call[0]).endsWith('/timer') && !String(call[0]).endsWith('/athletes'))
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
}

/** What each run PATCH asked, without its request key (patchKeys reads those). */
function patchCalls(fetchMock: jest.Mock): Array<Record<string, unknown>> {
  return patchBodies(fetchMock).map((body) => Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'request_key')));
}

/** The request key each run PATCH carried (a kept save sends its own on every send). */
function patchKeys(fetchMock: jest.Mock): unknown[] {
  return patchBodies(fetchMock).map((body) => body.request_key);
}

function logPostCalls(fetchMock: jest.Mock): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((call) => String(call[0]).includes('/api/pilot/coach/intervention-executions') && (call[1] as RequestInit | undefined)?.method === 'POST')
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
}

async function renderLive(
  run: LiveSessionScriptRun,
  handlers: Handlers = {},
  callbacks: { onSettled?: jest.Mock; onRunGone?: jest.Mock } = {},
) {
  const fetchMock = mockFetch(handlers);
  const onSettled = callbacks.onSettled ?? jest.fn();
  const onRunGone = callbacks.onRunGone ?? jest.fn();
  await act(async () => {
    render(
      <SessionScriptLiveDelivery initialRun={run} onSettled={onSettled} onRunGone={onRunGone} />,
    );
  });
  return { fetchMock, onSettled, onRunGone };
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('live surface renders the real script and run', () => {
  it("labels the current block's template facts as the template's, in words (F-078)", async () => {
    await renderLive(liveRun(), {
      detail: () => jsonResponse({
        script: scriptDetail({
          blocks: [
            block('blk-1', 1, 'Arrival and wraps'),
            block('blk-2', 2, 'Jab drill', { what_to_say: null, what_to_explain: 'From the template: Warm-up, 3 reps', what_to_watch: null, what_to_fix: null }),
          ],
        }),
      }),
    });

    expect((await screen.findAllByText('Warm-up, 3 reps')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/From the template/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Explain/)).not.toBeInTheDocument();
  });

  it('shows the script name, server elapsed time, running state, and the current block distinctly', async () => {
    await renderLive(liveRun());

    expect(screen.getByText('Friday sparring')).toBeInTheDocument();
    // 125 seconds from the SERVER, formatted -- not computed from started_at.
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('2:05');
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
    expect(screen.getByText(/the plan as it was when the session started \(version 3\)/)).toBeInTheDocument();

    // The current block is first-class and its authored fields render.
    expect(screen.getByText('Current block')).toBeInTheDocument();
    expect(screen.getAllByText('Add slip and visual response').length).toBeGreaterThan(0);
    expect(screen.getByText(/Eyes on the chest/)).toBeInTheDocument();
    // Null authored fields say "Not written yet", never a hidden line or an empty label:
    // the current block has Say filled, and Explain, Watch and Fix empty.
    expect(screen.getByText('Fix:')).toBeInTheDocument();
    expect(screen.getAllByText('Not written yet')).toHaveLength(3);

    // Position labels: before the cursor is Earlier, after it is Upcoming.
    const items = blockItems();
    expect(items[0].textContent).toContain('Earlier');
    expect(items[1].textContent).toContain('Current');
    expect(items[2].textContent).toContain('Upcoming');
  });

  it('warns when the plan shown is a different version than the run pinned', async () => {
    await renderLive(liveRun({ script_version: 2 }));
    expect(await screen.findByText(/The plan below is version 3; this session pinned version 2/)).toBeInTheDocument();
  });

  it('a failed plan read keeps the session controls and says the plan is missing, not empty', async () => {
    await renderLive(liveRun(), { detail: () => jsonResponse({}, false) });

    expect(screen.getByText(/The plan for this session could not be loaded/)).toBeInTheDocument();
    // The run is still live and still controllable.
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End session...' })).toBeInTheDocument();
    // No block can be named, so navigation is disabled rather than guessing.
    expect(screen.getByRole('button', { name: 'Next block' })).toBeDisabled();
    expect(blockItems()).toEqual([]);
  });
});

// Look B on the coach's console (lane L39 PR 3): the tiles are mounted as its top row, and the
// console sits INSIDE the wall-board kit's scope -- the kit's rules are `.ge-wallboard .ge-frame`,
// so a scope on the board itself would draw no frame at all (the review that caught it).
describe("the coach's console in look B", () => {
  it('mounts the top row of tiles, and a tile read this test does not serve says so in words', async () => {
    await renderLive(liveRun());
    expect(screen.getByRole('region', { name: 'Attendance today' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Need attention · your athletes' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'SHADOW queue' })).toBeInTheDocument();
    expect(await screen.findAllByText('Could not read')).toHaveLength(3);
    // The pain tile's unread feed says so in its own tile (lane U2-6b), never as a number.
    const pain = within(screen.getByRole('region', { name: 'Athlete pain reports' }));
    expect(pain.getByText('Pain reports: not checked').previousSibling).toHaveTextContent(/^\?$/);
  });

  it('sits in the frame with the kit scope on an ancestor, where the kit rules reach it', async () => {
    await renderLive(liveRun());
    const console_ = screen.getByRole('region', { name: 'Live session delivery' });
    expect(console_).toHaveClass('ge-frame');
    expect(console_).not.toHaveClass('ge-wallboard');
    expect(console_.parentElement?.closest('.ge-wallboard')).not.toBeNull();
  });
});

describe('the server owns the clock', () => {
  it('ticks the display forward between responses without ever writing time back', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderLive(liveRun({ elapsed_seconds: 125 }));

    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('2:05');
    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('2:08');

    // Presentation only: the tick produced zero requests. (The round timer and who-is-here each
    // read once when the screen opens, by GET; neither is the clock.)
    expect(patchCalls(fetchMock)).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/runs') && !String(call[0]).endsWith('/timer') && !String(call[0]).endsWith('/athletes')),
    ).toHaveLength(0);
  });

  it('a paused run\'s display is frozen and Resume is the offered action', async () => {
    jest.useFakeTimers();
    await renderLive(liveRun({ is_paused: true, paused_at: '2026-08-14T22:05:00.000Z', elapsed_seconds: 300 }));

    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('5:00');
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('5:00');
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause session' })).not.toBeInTheDocument();
  });

  it('adopts the server\'s elapsed value after a mutation, not its own count', async () => {
    const { fetchMock } = await renderLive(liveRun({ elapsed_seconds: 125 }), {
      // The server says 200 seconds, whatever this tab believed.
      patch: () => jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x', elapsed_seconds: 200 }) }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });

    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('3:20');
    expect(patchCalls(fetchMock)).toEqual([{ action: 'pause' }]);
  });
});

describe('pause and resume', () => {
  it('pause sends exactly the pause action and shows the paused state the server returned', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x', elapsed_seconds: 130 }) }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'pause' }]);
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
  });

  it('a double-tap on pause sends one request', async () => {
    let release: (() => void) | undefined;
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) }));
        }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    // The send now follows the queue's account check (W4 item 7), so it is counted once that settles.
    await act(async () => {});
    expect(patchCalls(fetchMock)).toHaveLength(1);

    await act(async () => {
      release?.();
    });
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
  });

  it('resume sends exactly the resume action and unfreezes into the running state', async () => {
    const { fetchMock } = await renderLive(
      liveRun({ is_paused: true, paused_at: 'x', elapsed_seconds: 300 }),
      { patch: () => jsonResponse({ run: liveRun({ elapsed_seconds: 300 }) }) },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume session' }));
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'resume' }]);
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
  });
});

// Lane U2-6a (Overwatch's 6a ruling; Q2 = A, Q3 = A, Q10 = A; Q1 corrected the "admin" premise).
describe('the Allow on a TV switch', () => {
  const allow = () => screen.getByRole('switch', { name: 'Allow on a TV' });

  it('a new run is not allowed on a TV; the switch sends show: true and adopts the server answer, in words', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: true }) }),
    });
    expect(allow()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Off')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(allow());
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'show_on_wall', show: true }]);
    expect(allow()).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('On')).toBeInTheDocument();
  });

  it('switching it off sends show: false -- an explicit value, never a toggle', async () => {
    const { fetchMock } = await renderLive(liveRun({ show_on_wall: true }), {
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: false }) }),
    });

    await act(async () => {
      fireEvent.click(allow());
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'show_on_wall', show: false }]);
    expect(allow()).toHaveAttribute('aria-checked', 'false');
  });

  it('the switch shows the server answer even on success: asked for true, told false, stays Off', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: false }) }),
    });

    await act(async () => {
      fireEvent.click(allow());
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'show_on_wall', show: true }]);
    expect(allow()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('a refused switch leaves the shown state as it was and says why', async () => {
    await renderLive(liveRun(), {
      patch: () => jsonResponse({ error: 'SOMETHING_ELSE' }, false, 422),
    });

    await act(async () => {
      fireEvent.click(allow());
    });

    expect(allow()).toHaveAttribute('aria-checked', 'false');
    // Words, never the stored code (UXB-09).
    expect(screen.getByRole('alert')).toHaveTextContent('That did not go through. Nothing was changed. Try again.');
    expect(screen.getByRole('alert')).not.toHaveTextContent('SOMETHING_ELSE');
  });

  // F-060: the TV has shown sessions since Release 21. The switch alone puts nothing on it; the
  // coach sends the run from Gym TVs, below the console on the class screen (Q3 = A).
  it('says how the session reaches a TV, not that TVs cannot show it', async () => {
    await renderLive(liveRun());
    expect(screen.getByText('With this on, send the session to a gym TV from Gym TVs below.')).toBeInTheDocument();
    expect(screen.queryByText(/does not show sessions yet/)).toBeNull();
  });
});

describe('the TV status line', () => {
  const tv = (overrides: Record<string, unknown> = {}) => ({
    tv_id: 'tv-1', tv_name: 'Ring TV', status: 'paired', current_run_id: null, ...overrides,
  });
  const tvReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/gym-tvs'));

  it.each([
    ['no TV is paired', [], 'No TV paired'],
    ['only an expired or disconnected TV, even one still naming this run', [tv({ status: 'expired', current_run_id: 'ssrun_1' }), tv({ tv_id: 'tv-2', status: 'disconnected' })], 'No TV paired'],
    ['a paired TV shows nothing', [tv()], 'Not on a TV'],
    ["a paired TV shows another session", [tv({ current_run_id: 'ssrun_other' })], 'Not on a TV'],
    ['a paired TV shows this session', [tv({ current_run_id: 'ssrun_1' })], 'ON Ring TV'],
    ['two paired TVs show it', [tv({ current_run_id: 'ssrun_1' }), tv({ tv_id: 'tv-2', tv_name: 'Lobby TV', current_run_id: 'ssrun_1' })], 'ON Ring TV, Lobby TV'],
  ])('when %s, it reads "%s"', async (_label, tvs, words) => {
    await renderLive(liveRun({ run_id: 'ssrun_1', show_on_wall: true }), { tvs: () => jsonResponse({ tvs }) });
    const badge = await screen.findByText(words);
    expect(badge.className).toBe(words.startsWith('ON ') ? 'badge badge--cleared' : 'badge badge--filed');
    expect(badge.textContent).toBe(`${words.startsWith('ON ') ? '✓' : '—'}${words}`);
    // When it was read is said, since nothing re-reads it on a timer.
    expect(screen.getByText(/^as of /)).toBeInTheDocument();
  });

  it('"ON" comes only from the TVs, never from the switch: allowed but not sent reads "Not on a TV"', async () => {
    await renderLive(liveRun({ show_on_wall: true }), { tvs: () => jsonResponse({ tvs: [tv()] }) });
    expect(await screen.findByText('Not on a TV')).toBeInTheDocument();
    expect(screen.queryByText(/^ON /)).toBeNull();
  });

  it.each([
    ['refused (403), for any role', () => jsonResponse({ error: 'Forbidden' }, false, 403)],
    ['a server fault', () => jsonResponse({}, false, 500)],
    ['an answer with no TV list', () => jsonResponse({})],
  ])('when the read is %s, it says "TV status not checked" and gives no read time', async (_label, answer) => {
    await renderLive(liveRun(), { tvs: answer });
    expect(await screen.findByText('TV status not checked')).toBeInTheDocument();
    // Unknown is not drawn like a known "not on a TV": its own glyph.
    expect(screen.getByText('TV status not checked').textContent).toBe('?TV status not checked');
    expect(screen.queryByText(/^as of /)).toBeNull();
    expect(screen.queryByText('No TV paired')).toBeNull();
  });

  it('reads the TVs when it opens and again after the switch changes, with no timer', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      tvs: () => jsonResponse({ tvs: [] }),
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: true }) }),
    });
    expect(tvReads(fetchMock)).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
    });
    expect(tvReads(fetchMock)).toHaveLength(2);
    expect(tvReads(fetchMock).every(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET')).toBe(true);
  });

  it('reads the TVs again when the screen says Gym TVs acted', async () => {
    const fetchMock = mockFetch({ tvs: () => jsonResponse({ tvs: [tv()] }) });
    let rerender: (ui: ReactElement) => void = () => {};
    await act(async () => {
      ({ rerender } = render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} tvStatusRefresh={0} />));
    });
    expect(tvReads(fetchMock)).toHaveLength(1);
    fetchMock.mockClear();
    mockFetch({ tvs: () => jsonResponse({ tvs: [tv({ current_run_id: 'ssrun_1' })] }) });
    await act(async () => {
      rerender(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} tvStatusRefresh={1} />);
    });
    expect(await screen.findByText('ON Ring TV')).toBeInTheDocument();
  });
});

describe('block movement always names the target block', () => {
  it('Next sends the following block\'s real id', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });

    // With the step on screen at the tap (WEEKONE-1 PR c).
    expect(patchCalls(fetchMock)).toEqual([{ action: 'advance', to_block_id: 'blk-3', from_block_id: 'blk-2' }]);
    const items = blockItems();
    expect(items[2].textContent).toContain('Current');
  });

  it('Previous sends the preceding block\'s real id', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-1' }) }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Previous block' }));
    });

    // Going back on purpose sends the step it is on now.
    expect(patchCalls(fetchMock)).toEqual([{ action: 'advance', to_block_id: 'blk-1', from_block_id: 'blk-2' }]);
  });

  it('jumping straight to any listed block sends that block\'s id', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-1' }) }),
    });

    // blk-1 and blk-3 are not current; the first Go button belongs to blk-1.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Go to this block' })[0]);
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'advance', to_block_id: 'blk-1', from_block_id: 'blk-2' }]);
  });

  // WEEKONE-1 PR c: a tap sent straight away can be refused too, when this screen is behind another
  // device. The words name the step, the run is read at once, and the buttons work from there.
  it('a move sent at once and refused names the step, reads the run at once, and the next tap works from there', async () => {
    let reads = 0;
    const { fetchMock } = await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: (body) => (body.from_block_id === 'blk-1'
        ? jsonResponse({ error: 'SESSION_RUN_MOVED_ELSEWHERE', current_block_id: 'blk-3' }, false, 409)
        : jsonResponse({ run: liveRun({ current_block_id: String(body.to_block_id) }) })),
      runsGet: () => { reads += 1; return jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }); },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('This move was not made: the class had already moved to Conditioning finish on another screen.');
    expect(reads).toBe(1);
    expect(blockItems()[2].textContent).toContain('Current');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Previous block' }));
    });
    expect(patchCalls(fetchMock).at(-1)).toEqual({ action: 'advance', to_block_id: 'blk-2', from_block_id: 'blk-3' });
    expect(blockItems()[1].textContent).toContain('Current');
  });

  it('a refused move whose read fails still names the step the refusal gave, never the old one as current', async () => {
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => jsonResponse({ error: 'SESSION_RUN_MOVED_ELSEWHERE', current_block_id: 'blk-3' }, false, 409),
      runsGet: () => jsonResponse({ error: 'unavailable' }, false, 503),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('This move was not made: the class had already moved to Conditioning finish on another screen.');
  });

  it('a refusal that names no step on screen still says the class moved, never a blank name', async () => {
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => jsonResponse({ error: 'SESSION_RUN_MOVED_ELSEWHERE', current_block_id: null }, false, 409),
      runsGet: () => jsonResponse({ error: 'unavailable' }, false, 503),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('This move was not made: the class had already moved on another screen.');
  });

  it('the server\'s refusal of a block outside the script is shown and the cursor does not move', async () => {
    await renderLive(liveRun(), {
      patch: () => jsonResponse({ error: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT' }, false, 422),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });

    expect(screen.getByRole('alert').textContent).toBe("That block is not part of this session's plan, so the session stayed where it was.");
    // The cursor stayed where the server left it.
    expect(blockItems()[1].textContent).toContain('Current');
  });
});

describe('finishing a session', () => {
  it('End session opens a settle panel instead of settling -- a stray tap changes nothing', async () => {
    const { fetchMock } = await renderLive(liveRun());

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));

    expect(screen.getByRole('button', { name: 'Record as completed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record as abandoned' })).toBeInTheDocument();
    expect(patchCalls(fetchMock)).toHaveLength(0);

    // Backing out is a real option.
    fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' }));
    expect(screen.queryByRole('button', { name: 'Record as completed' })).not.toBeInTheDocument();
  });

  it('completed finish sends the existing summary fields exactly and hands over the settled run', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: settledRow }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    // The plan is on screen, so the blocks are ticked rather than counted: the blocks reached start ticked.
    expect(screen.queryByLabelText('Blocks completed')).toBeNull();
    expect(screen.getByText(/2 of 3 ticked/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Add slip and visual response/ }));
    expect(screen.getByText(/1 of 3 ticked/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Athletes present'), { target: { value: '9' } });
    fireEvent.click(screen.getByLabelText('Reset protocol was used'));
    fireEvent.change(screen.getByLabelText('Deviation from the plan'), { target: { value: 'Cut conditioning short.' } });
    fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Slip line clicked.' } });
    fireEvent.change(screen.getByLabelText('What did not'), { target: { value: 'Room too loud for teaching minute.' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });

    expect(patchCalls(fetchMock)).toEqual([
      {
        action: 'finish',
        run_state: 'completed',
        blocks_done: ['blk-1'],
        athletes_present: 9,
        reset_protocol_used: true,
        deviation_note: 'Cut conditioning short.',
        what_worked: 'Slip line clicked.',
        what_did_not: 'Room too loud for teaching minute.',
        levels_shown: [],
      },
    ]);
    expect(onSettled).toHaveBeenCalledWith(settledRow, true);
  });

  it('the athletes present box starts from the athletes marked here, and the coach\'s own number is what is sent', async () => {
    const marked = {
      present: [
        { athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-08-14T22:05:00.000Z' },
        { athlete_id: 'ath-2', full_name: 'Ben Ortiz', marked_at: '2026-08-14T22:06:00.000Z' },
      ],
      gym: [
        { athlete_id: 'ath-1', full_name: 'Ada Reyes' },
        { athlete_id: 'ath-2', full_name: 'Ben Ortiz' },
        { athlete_id: 'ath-3', full_name: 'Cy Marsh' },
      ],
    };
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => jsonResponse(marked),
      patch: () => jsonResponse({ run: settledRow }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.getByLabelText('Athletes present')).toHaveValue('2');
    expect(screen.getByText('Filled in from the athletes marked here. Change it if your count is different.')).toBeInTheDocument();

    // The coach counted a late arrival nobody marked: their number wins and is what is saved.
    fireEvent.change(screen.getByLabelText('Athletes present'), { target: { value: '3' } });
    expect(screen.queryByText('Filled in from the athletes marked here. Change it if your count is different.')).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 3, levels_shown: ['ath-1', 'ath-2'] }]);
  });

  it('a number the coach typed stays when more athletes are marked afterwards (ruling G)', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => jsonResponse({
        present: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-08-14T22:05:00.000Z' }],
        gym: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }, { athlete_id: 'ath-3', full_name: 'Cy Marsh' }],
      }),
      patch: () => jsonResponse({ run: settledRow }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.getByLabelText('Athletes present')).toHaveValue('1');
    fireEvent.change(screen.getByLabelText('Athletes present'), { target: { value: '5' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark here Cy Marsh' }));
    });
    expect(screen.getByText('2 marked here.')).toBeInTheDocument();
    expect(screen.getByLabelText('Athletes present')).toHaveValue('5');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 5, levels_shown: ['ath-1', 'ath-3'] }]);
  });

  it('a count stated when the session started is kept; the marks do not replace it', async () => {
    await renderLive(liveRun({ athletes_present: 11 }), {
      presence: () => jsonResponse({
        present: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-08-14T22:05:00.000Z' }],
        gym: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }],
      }),
    });
    // The panel reads who is marked here when it opens (lane SP14): let that read land.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'End session...' })); });
    expect(screen.getByLabelText('Athletes present')).toHaveValue('11');
    expect(screen.queryByText('Filled in from the athletes marked here. Change it if your count is different.')).not.toBeInTheDocument();
  });

  it('with nobody marked the box stays empty, so no empty room is recorded that nobody counted', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => jsonResponse({ present: [], gym: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }] }),
      patch: () => jsonResponse({ run: settledRow }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.getByLabelText('Athletes present')).toHaveValue('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, levels_shown: [] }]);
  });

  it('abandoned is its own named outcome, not a variant of completed', async () => {
    const settledRow = { ...liveRun(), run_state: 'abandoned', ended_at: '2026-08-14T22:30:00.000Z' };
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: settledRow }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as abandoned' }));
    });

    // Overwatch on #2661, A: the ticks were not touched, so an abandoned finish states no blocks.
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'abandoned', levels_shown: [] }]);
    expect(onSettled).toHaveBeenCalledWith(settledRow, true);
  });

  // RUNS-1, Overwatch on #2661 option A: an abandoned finish records the ticks only if the coach
  // changed one; a completed finish records the ticks shown (since WEEKONE-1 PR b, the blocks reached).
  it('abandoned with the ticks untouched says so beside the button and sends no blocks; after a change it sends the ticks', async () => {
    const settledRow = { ...liveRun(), run_state: 'abandoned', ended_at: '2026-08-14T22:30:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), { patch: () => jsonResponse({ run: settledRow }) });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.getByText('Abandoned: the blocks are recorded only if you change a tick.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Add slip and visual response/ }));
    expect(screen.queryByText('Abandoned: the blocks are recorded only if you change a tick.')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as abandoned' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'abandoned', blocks_done: ['blk-1'], levels_shown: [] }]);
  });

  it('completed with the ticks untouched sends the blocks the session reached', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), { patch: () => jsonResponse({ run: settledRow }) });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, levels_shown: [] }]);
  });

  it('empty optional fields are omitted, never sent as zeroes', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: { ...liveRun(), run_state: 'completed' } }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });

    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, levels_shown: [] }]);
  });

  // RUNS-1 (26C-F2): unticking every block is a statement the coach made: [] is sent, not a count.
  it('every block unticked sends an empty list, and no typed count', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), { patch: () => jsonResponse({ run: settledRow }) });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    for (const box of screen.getAllByRole('checkbox', { name: /min · / }) as HTMLInputElement[]) {
      if (box.checked) fireEvent.click(box);
    }
    expect(screen.getByText(/0 of 3 ticked/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: [], levels_shown: [] }]);
  });

  it('with the plan unreadable on this console the typed count is offered and sent, with no ticks', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), {
      detail: () => jsonResponse({ error: 'unavailable' }, false, 503),
      patch: () => jsonResponse({ run: settledRow }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.queryByRole('checkbox', { name: /min · / })).toBeNull();
    fireEvent.change(screen.getByLabelText('Blocks completed'), { target: { value: '2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_completed: 2, levels_shown: [] }]);
  });

  it('a count typed while the plan was still loading is kept as typed, not replaced by the ticks', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), {
      detail: async () => { await held; return jsonResponse({ script: scriptDetail() }); },
      patch: () => jsonResponse({ run: settledRow }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    fireEvent.change(screen.getByLabelText('Blocks completed'), { target: { value: '1' } });
    await act(async () => {
      release();
      await held;
    });
    expect(screen.getByLabelText('Blocks completed')).toHaveValue('1');
    expect(screen.queryByRole('checkbox', { name: /min · / })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_completed: 1, levels_shown: [] }]);
  });

  it('a non-numeric count is refused before any request', async () => {
    // The plan could not be read on this console, so the typed count is offered (nothing is made up).
    const { fetchMock } = await renderLive(liveRun(), { detail: () => jsonResponse({ error: 'unavailable' }, false, 503) });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    fireEvent.change(screen.getByLabelText('Blocks completed'), { target: { value: 'five' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });

    expect(screen.getByRole('alert').textContent).toContain('whole number');
    expect(patchCalls(fetchMock)).toHaveLength(0);
  });
});

describe('a run that stops being live underneath the screen', () => {
  it('resyncs from the server and hands control back when nothing is live', async () => {
    const { onRunGone } = await renderLive(
      liveRun(),
      {
        patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
        runsGet: () => jsonResponse({ run: null }),
      },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });

    expect(onRunGone).toHaveBeenCalledWith(expect.stringContaining('no longer live'));
  });

  it('reloads the live run the server reports instead of trusting the stale screen', async () => {
    const fresher = liveRun({ elapsed_seconds: 500, current_block_id: 'blk-3' });
    const { onRunGone } = await renderLive(
      liveRun(),
      {
        patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
        runsGet: () => jsonResponse({ run: fresher }),
      },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });

    expect(onRunGone).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('8:20');
    expect(screen.getByRole('alert').textContent).toContain('out of date');
  });
});

// WEEKONE-1 PR b (Overwatch on #2754): End session starts with the blocks this session reached
// ticked, not every block. Nothing stores which blocks a run passed through, so this screen keeps
// them: what it did not see counts as every block up to the current one; a move made here adds only
// the block moved to (a jump leaves the blocks jumped over unticked); nothing is taken away (a step
// back keeps the blocks already taught).
describe('End session ticks the blocks this session reached (WEEKONE-1 PR b)', () => {
  const ticks = () => (screen.getAllByRole('checkbox', { name: /min · / }) as HTMLInputElement[]).map((box) => box.checked);
  const openEnd = () => fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
  async function moveTo(name: string | RegExp) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  }

  it('on block 2 of 3 the first two start ticked, with the words and a way to tick every block', async () => {
    const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), { patch: () => jsonResponse({ run: settledRow }) });
    openEnd();
    expect(ticks()).toEqual([true, true, false]);
    expect(screen.getByText(/Ticked: the blocks this session reached\. Change any that are wrong\. 2 of 3 ticked\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tick every block' }));
    expect(ticks()).toEqual([true, true, true]);
    // Every block is ticked: the button has nothing left to do and goes.
    expect(screen.queryByRole('button', { name: 'Tick every block' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: ALL_BLOCKS, levels_shown: [] }]);
  });

  it('"Tick every block" counts as a change, so an abandoned finish sends the ticks', async () => {
    const settledRow = { ...liveRun(), run_state: 'abandoned', ended_at: '2026-08-14T22:30:00.000Z' };
    const { fetchMock } = await renderLive(liveRun(), { patch: () => jsonResponse({ run: settledRow }) });
    openEnd();
    fireEvent.click(screen.getByRole('button', { name: 'Tick every block' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as abandoned' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'abandoned', blocks_done: ALL_BLOCKS, levels_shown: [] }]);
  });

  it('stepping back keeps the blocks already reached: the starting ticks never go down', async () => {
    await renderLive(liveRun(), { patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-1' }) }) });
    await moveTo('Previous block');
    openEnd();
    expect(ticks()).toEqual([true, true, false]);
  });

  it('jumping ahead on this screen ticks the block jumped to and leaves the blocks jumped over unticked', async () => {
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }),
    });
    // From blk-1 the Go buttons are blk-2's and blk-3's; the second is blk-3.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Go to this block' })[1]);
    });
    openEnd();
    expect(ticks()).toEqual([true, false, true]);
  });

  it('a move this screen did not make counts as every block up to the current one', async () => {
    // The run was moved from block 1 to block 3 on another screen; this one learns it from a re-read
    // after a refused pause. Block 2 was passed on that screen, so it is ticked too.
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
      runsGet: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }),
    });
    await moveTo('Pause session');
    openEnd();
    expect(ticks()).toEqual([true, true, true]);
  });

  it('a move asked here that was refused does not count as made here when the run later shows that block', async () => {
    // Go to block 3 is refused; another screen then walks the run through block 2 to block 3.
    let call = 0;
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => (++call === 1
        ? jsonResponse({ error: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT' }, false, 422)
        : jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409)),
      runsGet: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }),
    });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Go to this block' })[1]);
    });
    await moveTo('Pause session');
    openEnd();
    expect(ticks()).toEqual([true, true, true]);
  });

  it('with the form open the ticks follow the session, and keep the coach\'s own change', async () => {
    let next = 'blk-3';
    await renderLive(liveRun({ current_block_id: 'blk-1' }), {
      patch: () => jsonResponse({ run: liveRun({ current_block_id: next }) }),
    });
    openEnd();
    expect(ticks()).toEqual([true, false, false]);
    next = 'blk-2';
    await moveTo('Next block');
    expect(ticks()).toEqual([true, true, false]);
    // The coach unticks one: it stays unticked, and a block reached later is still ticked.
    fireEvent.click(screen.getByRole('checkbox', { name: /Arrival and wraps/ }));
    expect(ticks()).toEqual([false, true, false]);
    next = 'blk-3';
    await moveTo('Next block');
    expect(ticks()).toEqual([false, true, true]);
  });

  it('a change made before the form was closed stays, and blocks reached after it are still ticked', async () => {
    await renderLive(liveRun(), { patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }) });
    openEnd();
    fireEvent.click(screen.getByRole('checkbox', { name: /Arrival and wraps/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' }));
    expect(screen.queryByRole('checkbox', { name: /min · / })).toBeNull();
    await moveTo('Next block');
    openEnd();
    expect(ticks()).toEqual([false, true, true]);
  });

  it('a current block that is not in the plan on screen keeps the typed box', async () => {
    await renderLive(liveRun({ current_block_id: 'blk-elsewhere' }));
    openEnd();
    expect(screen.queryByRole('checkbox', { name: /min · / })).toBeNull();
    expect(screen.getByLabelText('Blocks completed')).toBeInTheDocument();
  });
});

describe('logging an intervention against this run', () => {
  it('sends the run\'s own id as session_run_id and shows the logged execution', async () => {
    const { fetchMock } = await renderLive(liveRun());

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), {
      target: { value: 'proto-1' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });

    expect(logPostCalls(fetchMock)).toEqual([
      { athlete_id: 'ath-1', protocol_id: 'proto-1', session_run_id: 'ssrun_1', request_key: expect.any(String) },
    ]);
    expect(screen.getByText('Round-3 endurance block')).toBeInTheDocument();
    expect(screen.getByText('logged')).toBeInTheDocument();
  });

  it('refuses to submit before an athlete and a protocol are both picked, with no request sent', async () => {
    const { fetchMock } = await renderLive(liveRun());

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });

    expect(screen.getByRole('alert').textContent).toContain('Pick an athlete and a protocol first.');
    expect(logPostCalls(fetchMock)).toHaveLength(0);
  });

  it('a protocol authored for a different athlete never appears once that athlete is picked', async () => {
    await renderLive(liveRun(), {
      protocols: () =>
        jsonResponse({
          items: [
            { protocol_id: 'proto-mine', title: 'For Jordan only', version: 1, athlete_id: 'ath-1', status: 'active' },
            { protocol_id: 'proto-other', title: 'For someone else', version: 1, athlete_id: 'ath-2', status: 'active' },
            { protocol_id: 'proto-shared', title: 'Org-wide protocol', version: 1, athlete_id: null, status: 'active' },
          ],
        }),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });

    const protocolSelect = screen.getByLabelText('Protocol');
    expect(within(protocolSelect).getByText('For Jordan only (v1)')).toBeInTheDocument();
    expect(within(protocolSelect).getByText('Org-wide protocol (v1)')).toBeInTheDocument();
    expect(within(protocolSelect).queryByText('For someone else (v1)')).not.toBeInTheDocument();
  });

  it('the server\'s refusal is shown and nothing is added to the logged list', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: () => jsonResponse({ error: 'Not found' }, false, 404),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), {
      target: { value: 'proto-1' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });

    expect(screen.getByRole('alert').textContent).toContain('Not found');
    expect(screen.queryByText('logged')).not.toBeInTheDocument();
    expect(logPostCalls(fetchMock)).toHaveLength(1);
  });

  it('a failed roster or protocol load disables logging instead of pretending the lists are empty', async () => {
    await renderLive(liveRun(), { athletes: () => jsonResponse({}, false, 500) });

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    expect(await screen.findByText(/athlete roster could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeDisabled();
  });

  describe('the setting, the start and the decision (SHADOW-LEDGER-1)', () => {
    const SETTING = 'Setting trained in (optional)';
    const DECISION = 'Decision behind this (optional)';
    const pick = (label: string, value: string) => act(async () => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    });
    const log = () => act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });
    const valueOf = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
    const decisions = () => jsonResponse({
      ok: true,
      decisions: [
        { decision_id: 'd-1', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' },
        { decision_id: 'd-old', decided_at: '2026-08-01T16:00:00.000Z', status: 'reversed' },
      ],
    });
    async function openPanel(handlers: Handlers = {}) {
      const { fetchMock } = await renderLive(liveRun(), { decisions, ...handlers });
      fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
      await screen.findByLabelText('Athlete');
      await pick('Athlete', 'ath-1');
      await pick('Protocol', 'proto-1');
      return fetchMock;
    }

    it('asks the server for no decision details, whichever athlete is picked', async () => {
      const fetchMock = await openPanel({
        athletes: () => jsonResponse({ items: [...DEFAULT_LOG_ATHLETES, { athlete_id: 'ath-2', full_name: 'Sam Q.' }] }),
      });
      await pick('Athlete', 'ath-2');
      const asked = fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/shadow/decisions'));
      expect(asked.map((url) => url.slice(url.indexOf('/api/')))).toEqual([
        '/api/pilot/shadow/decisions?athleteId=ath-1&details=none', '/api/pilot/shadow/decisions?athleteId=ath-2&details=none',
      ]);
    });

    it('opens with nothing answered, and what the coach answered is sent', async () => {
      const fetchMock = await openPanel();
      expect([valueOf(SETTING), valueOf('When it started (optional)'), valueOf(DECISION)]).toEqual(['', '', '']);
      await pick(SETTING, 'context:technical_sparring');
      await pick(DECISION, 'd-1');
      await pick('When it started (optional)', 'earlier');
      await pick('Started at (gym time)', '2026-08-15T17:30');
      await log();
      expect(logPostCalls(fetchMock)).toEqual([{
        athlete_id: 'ath-1', protocol_id: 'proto-1', session_run_id: 'ssrun_1', request_key: expect.any(String),
        trained_task_context_key: 'context:technical_sparring', decision_id: 'd-1', actual_start: '2026-08-15T17:30',
      }]);
      expect([valueOf(SETTING), valueOf('When it started (optional)'), valueOf(DECISION)]).toEqual(['', '', '']);
    });

    it('"Earlier" with no time is stopped on the page', async () => {
      const fetchMock = await openPanel();
      await pick('When it started (optional)', 'earlier');
      await log();
      expect(logPostCalls(fetchMock)).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent('Say when it started');
    });

    it('"Now" is the tap: the wait for the before picture is counted', async () => {
      let clock = 1_000;
      jest.spyOn(performance, 'now').mockImplementation(() => clock);
      const fetchMock = await openPanel({ logGet: () => { clock += 2_500; return jsonResponse({ items: [] }); } });
      await pick('When it started (optional)', 'now');
      await log();
      expect(logPostCalls(fetchMock)[0].started_ms_ago).toBe(2_500);
    });

    it('"Now" sent today\'s way after the clock moved forward: no start is stored, and that is said', async () => {
      const fetchMock = await openPanel({
        logGet: () => { jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000); return jsonResponse({ items: [] }); },
        logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z', actual_start: null } }),
      });
      await pick('When it started (optional)', 'now');
      await log();
      expect(logPostCalls(fetchMock)[0].started_ms_ago).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('saved without a start time');
    });

    it('today\'s way, a key that wrote another account\'s log is not this log: said, and the next tap has a key of its own', async () => {
      const fetchMock = await openPanel({
        logPost: () => jsonResponse({ item: { execution_id: 'exec-a', created_at: '2026-08-17T00:00:00.000Z' }, replayed: true, replayed_own: false }),
      });
      await log();
      expect(screen.getByRole('alert')).toHaveTextContent('another account had already logged it');
      expect(screen.queryByText('logged')).toBeNull();
      await log();
      const [first, second] = logPostCalls(fetchMock);
      expect(second.request_key).not.toBe(first.request_key);
    });

    it('a standing decision is offered by its date and time only, and no text is shown even from a server that still sends it', async () => {
      await openPanel({
        decisions: () => jsonResponse({
          decisions: [
            { decision_id: 'd-1', decision_text: 'Hold the guard work', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' },
            { decision_id: 'd-old', decision_text: 'A reversed one', decided_at: '2026-08-01T16:00:00.000Z', status: 'reversed' },
          ],
        }),
      });
      expect(Array.from((screen.getByLabelText(DECISION) as HTMLSelectElement).options).map((option) => option.textContent))
        .toEqual(['None named', 'Aug 10, 2026, 12:00 PM']);
      expect(document.body.innerHTML).not.toContain('Hold the guard work');
    });

    it('closed and opened again, the panel is unanswered', async () => {
      await openPanel();
      await pick(SETTING, 'context:open_floor');
      await pick('When it started (optional)', 'now');
      await pick(DECISION, 'd-1');
      fireEvent.click(screen.getByRole('button', { name: 'Done logging' }));
      fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
      await screen.findByText(/cannot be added or changed once this is logged/);
      expect([valueOf(SETTING), valueOf('When it started (optional)'), valueOf(DECISION)]).toEqual(['', '', '']);
    });

    it.each([
      ['2026-08-15T21:30:41.000Z', false],
      ['2026-08-15T20:00:00.000Z', true],
    ])('a record answered with another start than the one typed is said (%s)', async (actualStart, said) => {
      await openPanel({ logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z', actual_start: actualStart }, replayed: true }) });
      await pick('When it started (optional)', 'earlier');
      await pick('Started at (gym time)', '2026-08-15T17:30');
      await log();
      expect(screen.queryByText(/was already logged for Jordan P\. in this session/) !== null).toBe(said);
    });

    it('answers given while a log is on its way stay for the next one', async () => {
      let release: (response: Response) => void = () => undefined;
      await openPanel({ logPost: () => new Promise<Response>((resolve) => { release = resolve; }) });
      await pick('When it started (optional)', 'now');
      await log();
      await pick(SETTING, 'context:open_floor');
      await act(async () => { release(jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } })); });
      expect(screen.getByText('logged')).toBeInTheDocument();
      expect(valueOf(SETTING)).toBe('context:open_floor');
      // Untouched since, so it was the first log's: not carried onto the next.
      expect(valueOf('When it started (optional)')).toBe('');
    });

    it('a decision picked for one athlete is dropped when another is chosen', async () => {
      const fetchMock = await openPanel({
        athletes: () => jsonResponse({ items: [...DEFAULT_LOG_ATHLETES, { athlete_id: 'ath-2', full_name: 'Sam K.' }] }),
      });
      await pick(DECISION, 'd-1');
      await pick('Athlete', 'ath-2');
      expect(valueOf(DECISION)).toBe('');
      await pick('Protocol', 'proto-1');
      await log();
      expect(logPostCalls(fetchMock)[0]).not.toHaveProperty('decision_id');
    });

    it('a "Now" before the session began is said in words, and the answers stay to be changed', async () => {
      await openPanel({ logPost: () => jsonResponse({ error: 'started_ms_ago puts the start before this live session began.' }, false, 400) });
      await pick('When it started (optional)', 'now');
      await log();
      expect(screen.getByRole('alert')).toHaveTextContent('"Now" fell before this session began. Log it again, or choose "Not answered"');
      expect(screen.getByRole('alert')).not.toHaveTextContent('started_ms_ago');
      expect(valueOf('When it started (optional)')).toBe('now');
    });

    it.each([['now', true], ['', false]])('a log answered with an earlier tap\'s record says so only when it said "Now" (%s)', async (when, said) => {
      await openPanel({ logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' }, replayed: true }) });
      if (when) await pick('When it started (optional)', when);
      await log();
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(screen.queryByText(/was already logged for Jordan P\. in this session/) !== null).toBe(said);
    });
  });
});

describe('readiness is not presence', () => {
  /* THE DEFECT THIS REPLACES.
   *
   * This screen carried an "On the floor" panel that listed every athlete
   * returned by /api/pilot/coach/readiness-board and called them "athletes
   * with a fresh check-in". The readiness board reads pilot.readiness, and
   * every row in that table was typed by a staff member during intake review
   * -- method 'staff_entered_intake' or 'UNKNOWN', and nothing else exists
   * (readinessProvenance.ts). Nobody arrived. Nobody checked in. Nothing was
   * observed.
   *
   * The test that used to stand here asserted the substitution was working:
   * it fed one board row and required that athlete to render as present. It
   * was green, and it was pinning the bug.
   *
   * THE MUTATION IS THE CASE ITSELF. A fresh staff-entered readiness row, with
   * no presence fact anywhere, must not put an athlete on the floor. Because
   * there is no authorized presence source for a coach today -- athlete
   * check-ins are self-only by contract, and attendance is the register --
   * the honest outcome is that the panel does not exist, so the assertion is
   * that nothing on this screen makes a presence claim at all.
   */
  const freshStaffEnteredReadiness = (id: string) => ({
    athlete_id: id,
    status: 'GREEN',
    score: 8,
    measured_at: new Date().toISOString(),
    // The provenance that proves this is a desk judgement, not an arrival.
    method: 'staff_entered_intake',
    reliability_status: '',
    validity_status: '',
    evidence_class: '',
  });

  it('a fresh staff-entered readiness row does not put an athlete on the floor', async () => {
    await renderLive(liveRun(), {
      roster: () => jsonResponse({
        items: [{
          athlete_id: 'ath-1',
          account_id: null,
          full_name: 'Jordan Packer',
          initials: 'JP',
          ring_name: null,
          photo_available: false,
        }],
      }),
      readinessBoard: () => jsonResponse({ items: [freshStaffEnteredReadiness('ath-1')] }),
    });

    // The requirement stated directly: athlete A is not on this screen. The
    // region and phrasing assertions below are the supporting cast -- this is
    // the one that fails if a future panel renders the same substitution under
    // any other heading.
    expect(screen.queryByText('Jordan Packer')).not.toBeInTheDocument();

    expect(screen.queryByRole('region', { name: 'On the floor' })).not.toBeInTheDocument();
    expect(screen.queryByText(/on the floor/i)).not.toBeInTheDocument();
    // And no weaker phrasing of the same claim survived the removal.
    expect(screen.queryByText(/fresh check-in/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/checked in/i)).not.toBeInTheDocument();
  });

  it('does not read the readiness board at all', async () => {
    // Repointing the panel at a different query would satisfy the assertions
    // above while keeping a triage feed on a delivery screen. The request
    // itself is what must be gone.
    const { fetchMock } = await renderLive(liveRun(), {
      readinessBoard: () => jsonResponse({ items: [freshStaffEnteredReadiness('ath-1')] }),
    });

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/api/pilot/coach/readiness-board'))).toBe(false);
  });

  it('does not reach for athlete check-ins instead', async () => {
    // app/api/pilot/athlete/check-in/route.ts is SELF ONLY and says so:
    // "coach/admin views of arrivals are a later, separate read surface".
    // Swapping one unauthorized presence proxy for another is the failure
    // mode this case exists to catch.
    const { fetchMock } = await renderLive(liveRun());

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('check-in'))).toBe(false);
  });

  it('the session controls are unaffected by the removal', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      patch: () => jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });
    expect(patchCalls(fetchMock)).toEqual([{ action: 'pause' }]);
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
  });
});

describe('the round timer (WO-N1-03)', () => {
  it("the live screen carries the run's round timer, read from its own route with a GET only", async () => {
    const { fetchMock } = await renderLive(liveRun());
    const section = await screen.findByRole('region', { name: 'Round timer' });
    expect(within(section).getByText('No rounds set for this session.')).toBeInTheDocument();
    const timerCalls = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/runs/ssrun_1/timer'));
    expect(timerCalls.length).toBeGreaterThan(0);
    for (const call of timerCalls) {
      expect((call[1] as RequestInit | undefined)?.method ?? 'GET').toBe('GET');
    }
    // A timer read is never a session action.
    expect(patchCalls(fetchMock)).toEqual([]);
  });
});

// Issue #1523 (Jason 2026-10-12, "allow a plain session"): a session with no plan.
describe('a plain session', () => {
  const plainRun = () => liveRun({ script_id: null, script_version: null, current_block_id: null });

  test('is named plainly, reads no plan, and offers no blocks to move between', async () => {
    const { fetchMock } = await renderLive(plainRun());

    expect(screen.getByRole('heading', { name: 'Plain session' })).toBeTruthy();
    expect(screen.queryByText(/Pinned at version/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous block' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next block' })).toBeNull();
    expect(screen.queryByText(/Loading the plan/)).toBeNull();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('script_id='))).toBe(false);
  });

  test('pauses, goes on the TV, and keeps the clock like any session', async () => {
    const { fetchMock } = await renderLive(plainRun(), {
      patch: (body) => jsonResponse({
        run: {
          ...plainRun(),
          is_paused: body.action === 'pause',
          show_on_wall: body.action === 'show_on_wall' ? body.show === true : false,
        },
      }),
    });

    expect(screen.getByLabelText('Elapsed delivery time').textContent).toBe('2:05');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
    });

    expect(patchCalls(fetchMock)).toEqual([
      { action: 'pause' },
      { action: 'show_on_wall', show: true },
    ]);
  });
});

test('a plain session is not asked how many blocks it completed', async () => {
  await renderLive(liveRun({ script_id: null, script_version: null, current_block_id: null }));
  // The panel reads who is marked here when it opens (lane SP14): let that read land.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'End session...' })); });
  expect(screen.queryByLabelText('Blocks completed')).toBeNull();
  expect(screen.getByLabelText('Athletes present')).toBeTruthy();
});

// ChatGPT pilot audit 2026-10-17, item 1. A lost answer does not prove a write failed: the server
// may already have committed it. Every write here now says one of three things -- refused (4xx,
// in words), saved, or not saved -- and says "saved" or "not saved" only after reading what the
// server holds. Never "nothing was changed" on a guess, and never an invitation to repeat a write
// that already landed.
describe('a write whose answer proves nothing is checked against the server (audit 2026-10-17 item 1)', () => {
  const dropped = () => Promise.reject(new TypeError('Failed to fetch'));
  const runsGetCalls = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/api/pilot/session-scripts/runs'));
  const NOT_SAVED = 'No clear answer came back, and the server shows it was not saved. Try again.';
  const UNCHECKED = 'No clear answer came back and the server could not be checked. Reload the page before trying again.';

  const runActions = [
    { action: 'pause', start: liveRun(), button: 'Pause session', saved: liveRun({ is_paused: true, paused_at: 'x' }), words: 'the session is paused', badge: 'PAUSED' },
    { action: 'resume', start: liveRun({ is_paused: true, paused_at: 'x' }), button: 'Resume session', saved: liveRun(), words: 'the session is running', badge: 'RUNNING' },
    { action: 'advance', start: liveRun(), button: 'Next block', saved: liveRun({ current_block_id: 'blk-3' }), words: 'the session is on Conditioning finish', badge: null },
    // Lane U2-6a: the switch allows a TV; the words say that, not that the session is on one.
    { action: 'show_on_wall', start: liveRun(), button: 'Allow on a TV', saved: liveRun({ show_on_wall: true }), words: 'the session is allowed on a TV', badge: 'On' },
  ] as const;

  async function press(name: string) {
    await act(async () => {
      // The TV control is a switch (lane U2-6a); the others are buttons.
      fireEvent.click(screen.queryByRole('button', { name }) ?? screen.getByRole('switch', { name }));
    });
  }

  describe.each(runActions)('$action', ({ start, button, saved, words, badge }) => {
    it('(a) the request never reached the server: the server shows it was not saved, so try again', async () => {
      const { fetchMock } = await renderLive(start, { patch: dropped, runsGet: () => jsonResponse({ run: start }) });
      await press(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SAVED);
      expect(screen.queryByText(/nothing was changed/i)).toBeNull();
      expect(runsGetCalls(fetchMock)).toHaveLength(1);
    });

    it('(b) the server committed and the answer was lost: the screen says saved, shows it, and offers no repeat', async () => {
      await renderLive(start, { patch: dropped, runsGet: () => jsonResponse({ run: saved }) });
      await press(button);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(`No clear answer came back, but the server shows it was saved: ${words}.`);
      expect(alert).not.toHaveTextContent(/try again/i);
      if (badge) expect(screen.getByText(badge)).toBeInTheDocument();
    });

    it('(c) a yes with no run in it is checked, not trusted or ignored', async () => {
      await renderLive(start, { patch: () => jsonResponse({}), runsGet: () => jsonResponse({ run: saved }) });
      await press(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(`the server shows it was saved: ${words}.`);
    });

    it('(d) a refusal is shown in words and needs no check', async () => {
      const { fetchMock } = await renderLive(start, { patch: () => jsonResponse({ error: 'SOME_CODE' }, false, 422) });
      await press(button);
      expect(screen.getByRole('alert')).toHaveTextContent('That did not go through. Nothing was changed. Try again.');
      expect(runsGetCalls(fetchMock)).toHaveLength(0);
    });

    it('a server failure (5xx) is checked: it may have written before failing', async () => {
      await renderLive(start, {
        patch: () => jsonResponse({ error: 'Internal server error' }, false, 500),
        runsGet: () => jsonResponse({ run: saved }),
      });
      await press(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(`the server shows it was saved: ${words}.`);
    });

    it('when the check itself fails, the screen says it does not know', async () => {
      await renderLive(start, { patch: dropped, runsGet: () => jsonResponse({}, false, 500) });
      await press(button);
      expect(await screen.findByRole('alert')).toHaveTextContent(UNCHECKED);
    });
  });

  describe('finish', () => {
    const settledSummary = { run_id: 'ssrun_1', script_id: 'scr-friday', run_state: 'completed', delivered_by_me: true };

    async function finish() {
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      await press('Record as completed');
    }

    it('(a) the request never reached the server: the session is still live, so try again', async () => {
      const { onSettled } = await renderLive(liveRun(), { patch: dropped, runsGet: () => jsonResponse({ run: liveRun() }) });
      await finish();
      expect(await screen.findByRole('alert')).toHaveTextContent(NOT_SAVED);
      expect(onSettled).not.toHaveBeenCalled();
    });

    it('(b) the server finished it and the answer was lost: it is handed over as settled, with the outcome the server holds', async () => {
      const { onSettled, onRunGone } = await renderLive(liveRun(), {
        patch: dropped,
        runsGet: () => jsonResponse({ run: null }),
        finishedGet: () => jsonResponse({ runs: [settledSummary] }),
      });
      await finish();
      expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ run_id: 'ssrun_1', run_state: 'completed' }), true);
      expect(onRunGone).not.toHaveBeenCalled();
    });

    it('(c) a yes with no run in it is checked the same way', async () => {
      const { onSettled } = await renderLive(liveRun(), {
        patch: () => jsonResponse({}),
        runsGet: () => jsonResponse({ run: null }),
        finishedGet: () => jsonResponse({ runs: [{ ...settledSummary, run_state: 'abandoned' }] }),
      });
      await finish();
      expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ run_id: 'ssrun_1', run_state: 'abandoned' }), true);
    });

    it('(d) a refusal is shown in words and needs no check', async () => {
      const { fetchMock, onSettled } = await renderLive(liveRun(), { patch: () => jsonResponse({ error: 'SOME_CODE' }, false, 422) });
      await finish();
      expect(screen.getByRole('alert')).toHaveTextContent('That did not go through. Nothing was changed. Try again.');
      expect(runsGetCalls(fetchMock)).toHaveLength(0);
      expect(onSettled).not.toHaveBeenCalled();
    });

    it('not live and not found among the finished sessions: the screen says it does not know', async () => {
      const { onSettled } = await renderLive(liveRun(), {
        patch: dropped,
        runsGet: () => jsonResponse({ run: null }),
        finishedGet: () => jsonResponse({}, false, 500),
      });
      await finish();
      expect(await screen.findByRole('alert')).toHaveTextContent(UNCHECKED);
      expect(onSettled).not.toHaveBeenCalled();
    });
  });

  describe('logging an intervention', () => {
    const execution = (id: string) => ({
      execution_id: id,
      created_at: '2026-08-17T00:00:00.000Z',
      session_run_id: 'ssrun_1',
      protocol_id: 'proto-1',
      athlete_id: 'ath-1',
    });

    async function pickAndLog() {
      fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
      fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
      fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
      await press('Log intervention');
    }

    it('(a) the request never reached the server: the ledger shows nothing new, so try again', async () => {
      await renderLive(liveRun(), { logPost: dropped, logGet: () => jsonResponse({ items: [] }) });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No clear answer came back, and the server does not show the intervention yet. Try again -- it will not be logged twice.',
      );
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('(b) the server logged it and the answer was lost, on a page that does not know who sent it: never called logged, and no repeat is offered', async () => {
      let committed = false;
      const { fetchMock } = await renderLive(liveRun(), {
        logPost: () => {
          committed = true;
          return dropped();
        },
        logGet: () => jsonResponse({ items: committed ? [execution('exec-new')] : [] }),
      });
      await pickAndLog();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Check The Work before logging it again.');
      expect(alert).not.toHaveTextContent(/try again/i);
      expect(screen.queryByText('logged')).toBeNull();
      expect(logPostCalls(fetchMock)).toHaveLength(1);
    });

    it('an earlier log of the same pair in this run is not mistaken for this one', async () => {
      // exec-old was logged before a reload, so this screen's own list does not hold it.
      await renderLive(liveRun(), { logPost: dropped, logGet: () => jsonResponse({ items: [execution('exec-old')] }) });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('the server does not show the intervention yet. Try again -- it will not be logged twice.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('two tabs of one coach: another tab\'s new log of the pair is not taken for this tap, which sent its own key (OVERWATCH 7158257725)', async () => {
      let committed = false;
      await renderLive(liveRun(), {
        logPost: () => {
          committed = true;
          return dropped();
        },
        // Only the other tab's log, under its own key, is new.
        logGet: () => jsonResponse({ items: committed ? [{ ...execution('exec-other-tab'), request_key: 'other-tab-key' }] : [] }),
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('the server does not show the intervention yet. Try again -- it will not be logged twice.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('a log found under the key this tap sent is not called logged on a page that does not know who sent it', async () => {
      let committed = false;
      let key: unknown;
      await renderLive(liveRun(), {
        logPost: (body) => {
          committed = true;
          key = body.request_key;
          return dropped();
        },
        logGet: () => jsonResponse({
          items: committed ? [{ ...execution('exec-other-tab'), request_key: 'other-tab-key' }, { ...execution('exec-mine'), request_key: key }] : [],
        }),
      });
      await pickAndLog();
      expect(typeof key).toBe('string');
      expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('a retry of a tap whose first write landed late, into the retry\'s before picture, is found by its key: check The Work, never "not shown yet"', async () => {
      let reads = 0;
      let key: unknown;
      await renderLive(liveRun(), {
        logPost: (body) => {
          key = body.request_key;
          return dropped();
        },
        // Read 1: the first try's before picture; 2: its recovery read (its write has not committed
        // yet); 3 and 4: the retry's before picture and recovery read, both holding the first write.
        logGet: () => {
          reads += 1;
          return jsonResponse({ items: reads <= 2 ? [] : [{ ...execution('exec-late'), request_key: key }] });
        },
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('the server does not show the intervention yet. Try again -- it will not be logged twice.');
      await press('Log intervention');
      expect(await screen.findByText(/Check The Work before logging it again\./)).toBeInTheDocument();
      expect(reads).toBe(4);
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('a log found under this tap\'s own key with no before picture is not called logged either', async () => {
      let reads = 0;
      let key: unknown;
      await renderLive(liveRun(), {
        logPost: (body) => {
          key = body.request_key;
          return dropped();
        },
        logGet: () => {
          reads += 1;
          // The before picture cannot be read; the recovery read shows this tap's own log.
          return reads === 1 ? jsonResponse({}, false, 500) : jsonResponse({ items: [{ ...execution('exec-mine'), request_key: key }] });
        },
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('(c) a yes with no execution in it is checked, not read as a refusal', async () => {
      let committed = false;
      await renderLive(liveRun(), {
        logPost: () => {
          committed = true;
          return jsonResponse({});
        },
        logGet: () => jsonResponse({ items: committed ? [execution('exec-new')] : [] }),
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('(d) a refusal is shown in words and needs no check after it', async () => {
      const { fetchMock } = await renderLive(liveRun(), { logPost: () => jsonResponse({ error: 'Not found' }, false, 404) });
      await pickAndLog();
      expect(screen.getByRole('alert')).toHaveTextContent('Not found');
      const ledgerReads = fetchMock.mock.calls.filter(
        (call) => String(call[0]).includes('/intervention-executions?athlete_id=') && (call[1] as RequestInit | undefined)?.method !== 'POST',
      );
      // The before picture only.
      expect(ledgerReads).toHaveLength(1);
    });

    it('a server failure (5xx) is checked: it may have written before failing', async () => {
      let committed = false;
      await renderLive(liveRun(), {
        logPost: () => {
          committed = true;
          return jsonResponse({ error: 'Internal server error' }, false, 500);
        },
        logGet: () => jsonResponse({ items: committed ? [execution('exec-new')] : [] }),
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
    });

    it('when the check fails, the screen says it does not know and where to look', async () => {
      let posted = false;
      await renderLive(liveRun(), {
        logPost: () => {
          posted = true;
          return dropped();
        },
        logGet: () => (posted ? jsonResponse({}, false, 500) : jsonResponse({ items: [] })),
      });
      await pickAndLog();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'No clear answer came back and the server could not be checked. Check The Work before logging it again.',
      );
    });

    it('a failed before picture never stops the log, and a record it cannot place is not called saved', async () => {
      let posted = false;
      const { fetchMock } = await renderLive(liveRun(), {
        logPost: () => {
          posted = true;
          return dropped();
        },
        logGet: () => (posted ? jsonResponse({ items: [execution('exec-unplaced')] }) : jsonResponse({}, false, 500)),
      });
      await pickAndLog();
      expect(logPostCalls(fetchMock)).toHaveLength(1);
      expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });
  });
});

describe('the check after a lost answer keeps the once-only locks and covers every branch (audit 2026-10-17 item 1)', () => {
  const dropped = () => Promise.reject(new TypeError('Failed to fetch'));

  it('a run action stays locked while the server is being checked: a second tap sends nothing', async () => {
    let release: ((response: Response) => void) | undefined;
    const { fetchMock } = await renderLive(liveRun(), {
      patch: dropped,
      runsGet: () => new Promise<Response>((resolve) => { release = resolve; }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });
    expect(release).toBeDefined();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });
    expect(patchCalls(fetchMock)).toHaveLength(1);

    await act(async () => {
      release?.(jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('the server shows it was saved: the session is paused.');
    expect(patchCalls(fetchMock)).toHaveLength(1);
  });

  it('logging stays locked while the server is being checked: a second tap sends nothing', async () => {
    let release: ((response: Response) => void) | undefined;
    let ledgerReads = 0;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: dropped,
      logGet: () => {
        ledgerReads += 1;
        if (ledgerReads === 1) return jsonResponse({ items: [] });
        return new Promise<Response>((resolve) => { release = resolve; });
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });
    expect(release).toBeDefined();
    expect(screen.getByRole('button', { name: 'Logging...' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Logging...' }));
    });
    expect(logPostCalls(fetchMock)).toHaveLength(1);

    await act(async () => {
      release?.(jsonResponse({ items: [] }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('the server does not show the intervention yet. Try again -- it will not be logged twice.');
    expect(logPostCalls(fetchMock)).toHaveLength(1);
  });

  it('a run action whose session is no longer live hands control back', async () => {
    const { onRunGone } = await renderLive(liveRun(), { patch: dropped, runsGet: () => jsonResponse({ run: null }) });
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
    });
    expect(onRunGone).toHaveBeenCalledWith(expect.stringContaining('no longer live'));
  });

  it('a run action whose session was replaced shows the live one and says the screen was out of date', async () => {
    const other = liveRun({ run_id: 'ssrun_2', elapsed_seconds: 500 });
    const { onRunGone } = await renderLive(liveRun(), { patch: dropped, runsGet: () => jsonResponse({ run: other }) });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pause session' }));
    });
    expect(onRunGone).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('out of date');
    expect(screen.getByLabelText('Elapsed delivery time')).toHaveTextContent('8:20');
  });

  it('a finish whose live-session check fails says it could not be checked', async () => {
    const { onSettled } = await renderLive(liveRun(), { patch: dropped, runsGet: () => jsonResponse({}, false, 503) });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No clear answer came back and the server could not be checked. Reload the page before trying again.',
    );
    expect(onSettled).not.toHaveBeenCalled();
  });

  it('a finish not live and not among the finished sessions says the server does not show how it ended', async () => {
    const { onSettled } = await renderLive(liveRun(), {
      patch: dropped,
      runsGet: () => jsonResponse({ run: null }),
      finishedGet: () => jsonResponse({ runs: [{ run_id: 'ssrun_other', script_id: null, run_state: 'completed' }] }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record as completed' }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No clear answer came back, and the server does not show how this session ended. Reload the page before trying again.',
    );
    expect(onSettled).not.toHaveBeenCalled();
  });
});

// F-135 (lane L55). A check that finds nothing does not prove a write still in flight will not
// commit after it, so the retry the screen invites must not log the intervention a second time.
// Each tap of an athlete and protocol has one request key, sent again on its retry; the server
// answers a repeated key with the execution the first send started. The server here keeps
// executions by key the way the real one does (interventionExecutionReplay.pg.test.ts proves the
// real one).
describe('one tap, one intervention: a retry sends the same request key (F-135)', () => {
  const dropped = () => Promise.reject(new TypeError('Failed to fetch'));
  const NOT_YET = 'No clear answer came back, and the server does not show the intervention yet. Try again -- it will not be logged twice.';
  const PROTOCOLS = [
    ...DEFAULT_LOG_PROTOCOLS,
    { protocol_id: 'proto-2', title: 'Jab under fatigue', version: 1, athlete_id: null, status: 'active' },
  ];

  /** Executions kept by request key: a repeated key is answered with the execution it started. */
  function keyedServer() {
    const rows = new Map<string, { execution_id: string; created_at: string; session_run_id: string; protocol_id: string; athlete_id: string }>();
    const write = (body: Record<string, unknown>) => {
      const key = String(body.request_key);
      const existing = rows.get(key);
      if (existing) return jsonResponse({ item: existing, replayed: true });
      const row = {
        execution_id: `exec-${rows.size + 1}`,
        created_at: '2026-08-17T00:00:00.000Z',
        session_run_id: String(body.session_run_id),
        protocol_id: String(body.protocol_id),
        athlete_id: String(body.athlete_id),
      };
      rows.set(key, row);
      return jsonResponse({ item: row });
    };
    return { rows, write };
  }

  async function openLog() {
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
  }

  async function logWith(protocolId: string) {
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: protocolId } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
    });
  }

  it('a write that commits after the check, then the retry: same key, shown as logged, one record', async () => {
    const server = keyedServer();
    let lost: Record<string, unknown> | null = null;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: (body) => {
        if (!lost) {
          // The first send's answer is lost, and its write has not committed yet.
          lost = body;
          return dropped();
        }
        return server.write(body);
      },
      logGet: () => jsonResponse({ items: [...server.rows.values()] }),
    });
    await openLog();
    await logWith('proto-1');
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_YET);
    expect(screen.queryByText('logged')).toBeNull();

    // The first write commits now, after the check found nothing.
    if (lost) server.write(lost);

    await logWith('proto-1');
    expect(await screen.findAllByText('logged')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    const sent = logPostCalls(fetchMock);
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(server.rows.size).toBe(1);
  });

  it('once a tap is logged, the next tap of the same pair is a new intervention with a new key', async () => {
    const server = keyedServer();
    const { fetchMock } = await renderLive(liveRun(), { logPost: (body) => server.write(body) });
    await openLog();
    await logWith('proto-1');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
    expect(server.rows.size).toBe(2);
    expect(screen.getAllByText('logged')).toHaveLength(2);
  });

  it('a tap found by its key on a page that does not know who sent it stays open: the next tap of the pair is the same log, not a second one', async () => {
    const server = keyedServer();
    let first = true;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: (body) => {
        const answer = server.write(body);
        if (!first) return answer;
        first = false;
        return dropped();
      },
      logGet: () => jsonResponse({ items: [...server.rows.values()] }),
    });
    await openLog();
    await logWith('proto-1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(server.rows.size).toBe(1);
  });

  it('a refused retry keeps the key: the send before it may still commit', async () => {
    let posts = 0;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: () => {
        posts += 1;
        if (posts === 1) return dropped();
        if (posts === 2) return jsonResponse({ error: 'Not found' }, false, 404);
        return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
      logGet: () => jsonResponse({ items: [] }),
    });
    await openLog();
    await logWith('proto-1');
    await logWith('proto-1');
    expect(screen.getByRole('alert')).toHaveTextContent('Not found');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(sent).toHaveLength(3);
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).toBe(sent[0].request_key);
  });

  it('a server failure keeps the key', async () => {
    let posts = 0;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: () => {
        posts += 1;
        return jsonResponse({ error: 'Internal server error' }, false, 500);
      },
      logGet: () => jsonResponse({ items: [] }),
    });
    await openLog();
    await logWith('proto-1');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(posts).toBe(2);
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  it('a key refused as belonging to another intervention is dropped: the next tap is a new key', async () => {
    let refused = false;
    const { fetchMock } = await renderLive(liveRun(), {
      logPost: () => {
        if (refused) return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
        refused = true;
        return jsonResponse(
          { error: 'This request was already used to log a different intervention.', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' },
          false,
          409,
        );
      },
    });
    await openLog();
    await logWith('proto-1');
    expect(screen.getByRole('alert')).toHaveTextContent('"Round-3 endurance block" was already logged for Jordan P. in this session, so nothing new was logged.');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(sent).toHaveLength(2);
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  it('another protocol is another tap with its own key; coming back to the unsettled one reuses its key', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      protocols: () => jsonResponse({ items: PROTOCOLS }),
      logPost: dropped,
      logGet: () => jsonResponse({ items: [] }),
    });
    await openLog();
    await logWith('proto-1');
    await logWith('proto-2');
    await logWith('proto-1');
    const sent = logPostCalls(fetchMock);
    expect(sent.map((body) => body.protocol_id)).toEqual(['proto-1', 'proto-2', 'proto-1']);
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
    expect(sent[2].request_key).toBe(sent[0].request_key);
  });
});

// AUDIT 2026-10-17 ITEM 1. A plan made from a template carries a step's name,
// minutes, scale and note, not the drill's instructions. The coach opens the
// drill the current block links, from the drill library's own read, and comes
// back to the block with the session still running.
describe("the current block's drill instructions", () => {
  const LINKED = scriptDetail({
    blocks: [
      block('blk-1', 1, 'Arrival and wraps'),
      block('blk-2', 2, 'Jab drill', { drill_id: 'ref-jab-v1', scale_level: 'C' }),
      block('blk-3', 3, 'Conditioning finish'),
    ],
  });

  function referenceDrill() {
    return {
      drill_id: 'ref-jab-v1',
      name: 'Jab drill',
      discipline: 'boxing',
      category: 'technical',
      difficulty: 'beginner',
      version: 1,
      active: true,
      superseded_at: null,
      purpose: 'A straight jab from guard.',
      standard_setup: 'Partners at jab distance, one with pads.',
      execution: 'Step and jab on the call, then return to guard.',
      what_good_looks_like: 'The hand comes straight back to the chin.',
      what_bad_looks_like: '',
      common_errors: '',
      corrections: 'Elbow in before the next one.',
      contact_level: 'none',
      requires_coach_authorization: false,
      cues: [{ cue_text: 'Snap it back', cue_family: 'guard' }],
      scale_levels: [
        { scale_level: 'A', is_starting_point: false, demand_description: 'Shadow only.' },
        { scale_level: 'B', is_starting_point: true, demand_description: 'On pads at half speed.' },
        { scale_level: 'C', is_starting_point: false, demand_description: 'On pads at full speed.' },
      ],
      stop_rules: [],
      universal_stop_rules: [],
      secondary_skills: [],
      grounding_claim_ids: [],
    };
  }

  it('opens the linked drill in place: setup, how it runs, cues, corrections and the scale the block chose, with nothing sent', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({ drill: referenceDrill() }),
    });

    const sentBefore = fetchMock.mock.calls.length;
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });

    // Every request opening the drill sent is a read, to any route: the version the block links,
    // by the drill library's own read.
    const opening = fetchMock.mock.calls.slice(sentBefore);
    expect(opening.map((call) => (call[1] as RequestInit | undefined)?.method ?? 'GET')).toEqual(['GET']);
    expect(opening.map((call) => String(call[0]))).toEqual(['/api/pilot/drill-library?drill_id=ref-jab-v1']);
    // Lane U2-6e: before the click, the block's empty plan lines had already read that same version,
    // and no other drill, to show the drill's text.
    expect(new Set(fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('drill-library'))))
      .toEqual(new Set(['/api/pilot/drill-library?drill_id=ref-jab-v1']));
    const drill = await screen.findByRole('article', { name: 'Jab drill' });
    expect(within(drill).getByText('Partners at jab distance, one with pads.')).toBeInTheDocument();
    expect(within(drill).getByText('Step and jab on the call, then return to guard.')).toBeInTheDocument();
    expect(within(drill).getByText('Snap it back')).toBeInTheDocument();
    expect(within(drill).getByText('Elbow in before the next one.')).toBeInTheDocument();
    // The block's scale is open and named; the drill's usual starting level is not opened instead.
    const chosen = within(drill).getByText(/chosen for this block/).closest('details');
    expect(chosen).toHaveAttribute('open');
    expect(within(chosen as HTMLElement).getByText('On pads at full speed.')).toBeInTheDocument();
    expect(within(drill).getByText(/where to start/).closest('details')).not.toHaveAttribute('open');
    // Reading is not a write: the session is where it was.
    expect(patchCalls(fetchMock)).toEqual([]);
    expect(screen.getByRole('button', { name: 'Hide instructions: Jab drill' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Next block' })).toBeInTheDocument();
  });

  // Lane U2-6e (Overwatch option A, Q1 = A, Q2 = A, Q4 = A, 2026-11-19).
  it("the current block's empty lines show its drill's text, labelled \"From the drill\", before anything is opened", async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({
        drill: { ...referenceDrill(), field_drafts: { cues: true, what_good_looks_like: null, what_bad_looks_like: false, corrections: false } },
      }),
    });

    const card = (await screen.findByText('Current block')).parentElement as HTMLElement;
    expect(await within(card).findByText('Snap it back')).toBeInTheDocument();
    expect(Array.from(card.querySelectorAll('p.t-body')).map((line) => line.textContent)).toEqual([
      'Say (From the drill): Snap it back ◉DRAFT, FOR COACH REVIEW',
      'Explain: Not written yet',
      'Watch (From the drill): The hand comes straight back to the chin. (draft status not checked)',
      'Fix (From the drill): Elbow in before the next one.',
    ]);
    // Only the current block's drill was read, by GET, and nothing was written.
    const reads = fetchMock.mock.calls.filter(([url]) => String(url).includes('drill-library'));
    expect(reads.map(([url, init]) => [String(url), (init as RequestInit | undefined)?.method ?? 'GET']))
      .toEqual([['/api/pilot/drill-library?drill_id=ref-jab-v1', 'GET']]);
    expect(patchCalls(fetchMock)).toEqual([]);
    // The drill's own panel is still closed until the coach opens it.
    expect(screen.queryByRole('article', { name: 'Jab drill' })).not.toBeInTheDocument();
  });

  // The 6e follow-up (Overwatch QA = B on #1991, Q9 = A on #2001): the console's lines follow the
  // drill's own provenance where no label settles a field, as the plan page's do.
  it('a drill whose own provenance says DRAFT shows the mark where no label settles it; a non-draft label keeps none', async () => {
    await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({
        drill: {
          ...referenceDrill(),
          field_provenance: REQUIRES_FLOOR_VALIDATION_PROVENANCE[1],
          field_drafts: { cues: true, what_good_looks_like: null, what_bad_looks_like: false, corrections: false },
        },
      }),
    });
    const card = (await screen.findByText('Current block')).parentElement as HTMLElement;
    expect(await within(card).findByText('Snap it back')).toBeInTheDocument();
    expect(Array.from(card.querySelectorAll('p.t-body')).map((line) => line.textContent)).toEqual([
      'Say (From the drill): Snap it back ◉DRAFT, FOR COACH REVIEW',
      'Explain: Not written yet',
      'Watch (From the drill): The hand comes straight back to the chin. ◉DRAFT, FOR COACH REVIEW',
      'Fix (From the drill): Elbow in before the next one.',
    ]);
  });

  it('closes back to the block, and the running session is untouched', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({ drill: referenceDrill() }),
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });
    await screen.findByRole('article', { name: 'Jab drill' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Hide instructions: Jab drill' }));
    });

    expect(screen.queryByRole('article', { name: 'Jab drill' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View instructions: Jab drill' })).toHaveAttribute('aria-expanded', 'false');
    expect(patchCalls(fetchMock)).toEqual([]);
  });

  it('a block with no linked drill offers no instructions', async () => {
    await renderLive(liveRun({ current_block_id: 'blk-1' }), { detail: () => jsonResponse({ script: LINKED }) });

    expect(await screen.findByText('Current block')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /View instructions/ })).not.toBeInTheDocument();
  });

  it('when the session moves on, the drill opened from the last block is no longer shown', async () => {
    await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({ drill: referenceDrill() }),
      patch: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-3' }) }),
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });
    await screen.findByRole('article', { name: 'Jab drill' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });

    expect(screen.queryByRole('article', { name: 'Jab drill' })).not.toBeInTheDocument();
  });

  it('back on that block, the drill is closed until the coach opens it again', async () => {
    const moves = [liveRun({ current_block_id: 'blk-3' }), liveRun({ current_block_id: 'blk-2' })];
    await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({ drill: referenceDrill() }),
      patch: () => jsonResponse({ run: moves.shift() }),
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });
    await screen.findByRole('article', { name: 'Jab drill' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next block' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Previous block' }));
    });

    expect(screen.queryByRole('article', { name: 'Jab drill' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View instructions: Jab drill' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('a block whose chosen scale the drill has no level for opens the starting level as usual', async () => {
    await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: scriptDetail({ blocks: [block('blk-2', 2, 'Jab drill', { drill_id: 'ref-jab-v1', scale_level: 'C' })] }) }),
      drill: () => jsonResponse({ drill: { ...referenceDrill(), scale_levels: referenceDrill().scale_levels.slice(0, 2) } }),
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });

    const drill = await screen.findByRole('article', { name: 'Jab drill' });
    expect(within(drill).getByText(/where to start/).closest('details')).toHaveAttribute('open');
    expect(within(drill).queryByText(/chosen for this block/)).not.toBeInTheDocument();
  });

  it('a drill the library cannot open says so, not that it is missing', async () => {
    await renderLive(liveRun(), {
      detail: () => jsonResponse({ script: LINKED }),
      drill: () => jsonResponse({ error: 'boom' }, false, 500),
    });

    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'View instructions: Jab drill' }));
    });

    expect(await screen.findByText(/This is a failure to load, not a missing drill/)).toBeInTheDocument();
  });
});

// Both reviewers of 4da00ae (lane U2-6a): a panel beside the console must never work from an older
// copy of the run, and an old "ON" must not stand while the TVs are being read again.
describe('the console tells the screen the run it holds', () => {
  it('reports each run the server answers with, and the one it adopts when another is live', async () => {
    const onRunChange = jest.fn();
    mockFetch({
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: true }) }),
    });
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} onRunChange={onRunChange} />);
    });
    expect(onRunChange).toHaveBeenLastCalledWith(expect.objectContaining({ run_id: 'ssrun_1', show_on_wall: false }));
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
    });
    expect(onRunChange).toHaveBeenLastCalledWith(expect.objectContaining({ run_id: 'ssrun_1', show_on_wall: true }));
  });

  it('while the TVs are read again after the switch changes, the old status is not shown as current', async () => {
    let answer: (response: Response) => void = () => {};
    let reads = 0;
    mockFetch({
      tvs: () => {
        reads += 1;
        if (reads === 1) return jsonResponse({ tvs: [{ tv_id: 'tv-1', tv_name: 'Ring TV', status: 'paired', current_run_id: 'ssrun_1' }] });
        return new Promise<Response>((resolve) => { answer = resolve; });
      },
      patch: () => jsonResponse({ run: liveRun({ show_on_wall: false }) }),
    });
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun({ show_on_wall: true })} onSettled={jest.fn()} onRunGone={jest.fn()} />);
    });
    expect(await screen.findByText('ON Ring TV')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' }));
    });
    expect(screen.queryByText('ON Ring TV')).toBeNull();
    expect(screen.getByText('TV status not checked')).toBeInTheDocument();

    await act(async () => {
      answer(jsonResponse({ tvs: [{ tv_id: 'tv-1', tv_name: 'Ring TV', status: 'paired', current_run_id: null }] }));
    });
    expect(await screen.findByText('Not on a TV')).toBeInTheDocument();
  });
});

describe('kept saves (W4 item 7, OQ-3): run actions and the intervention log on a flaky connection', () => {
  const signedIn = () => jsonResponse({ authenticated: true, account_id: 'acct-a' });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    // Signed in first, then the queue reset: the sign-in makes the queue ask again who is signed in,
    // through the last test's fetch, and that ask must not outlive the reset.
    createPersistentRoleSession('coach');
    resetSaveQueueForTests();
  });

  afterEach(() => {
    // The console goes first: mounted, it asks who is signed in after a drop, and that answer would outlive the reset.
    cleanup();
    act(() => {
      resetSaveQueueForTests();
    });
  });

  // The console with the page's notice beside it, as /coach/class mounts them.
  async function renderKept(run: LiveSessionScriptRun, handlers: Handlers, callbacks: { onSettled?: jest.Mock; onRunGone?: jest.Mock } = {}) {
    const fetchMock = mockFetch({ session: signedIn, ...handlers });
    const onSettled = callbacks.onSettled ?? jest.fn();
    const onRunGone = callbacks.onRunGone ?? jest.fn();
    await act(async () => {
      render(
        <>
          <SessionScriptLiveDelivery initialRun={run} onSettled={onSettled} onRunGone={onRunGone} />
          <SaveQueueNotice />
        </>,
      );
      await jest.advanceTimersByTimeAsync(0);
    });
    return { fetchMock, onSettled, onRunGone };
  }

  function waitingLine(): HTMLElement | null {
    return (screen.queryByText(WAITING_WORDS)?.closest('[role="status"]') as HTMLElement | null | undefined) ?? null;
  }

  function signalsTo(fetchMock: jest.Mock, test: (url: string, init?: RequestInit) => boolean): unknown[] {
    return fetchMock.mock.calls
      .filter((call) => test(String(call[0]), call[1] as RequestInit | undefined))
      .map((call) => (call[1] as RequestInit).signal);
  }

  const isRunPatch = (url: string) => url.endsWith('/api/pilot/session-scripts/runs/ssrun_1');

  async function tap(name: string, role: 'button' | 'switch' = 'button') {
    await act(async () => {
      fireEvent.click(screen.getByRole(role, { name }));
      await jest.advanceTimersByTimeAsync(0);
    });
  }

  async function wait(ms: number) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }

  // OVERWATCH on #2754 (at f8ce58b5): a move tapped with no connection is kept, and the run on screen
  // stays where the server last had it until the save lands. End session counts a block this screen
  // moved to as reached from the tap: only the block moved to, a refused move's tick goes, and a
  // saved one stays with no gap.
  describe('End session counts kept moves from the tap (WEEKONE-1 PR b)', () => {
    const FIVE = scriptDetail({
      blocks: [1, 2, 3, 4, 5].map((n) => block(`blk-${n}`, n, `Block ${n}`)),
    });
    const ticks = () => (screen.getAllByRole('checkbox', { name: /min · / }) as HTMLInputElement[]).map((box) => box.checked);
    /** Run PATCHes fail as a lost connection while offline; online, each is answered with the block it asked for. */
    function connection() {
      const state = { online: false, refuse: new Set<string>() };
      const patch = (body: Record<string, unknown>) => {
        if (!state.online) throw new TypeError('Failed to fetch');
        if (body.action === 'advance') {
          const to = String(body.to_block_id);
          if (state.refuse.has(to)) return jsonResponse({ error: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT' }, false, 422);
          return jsonResponse({ run: liveRun({ current_block_id: to }) });
        }
        return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: '2026-08-14T23:00:00.000Z' } });
      };
      return { state, patch };
    }
    const lastFinish = (fetchMock: jest.Mock) => patchCalls(fetchMock).filter((call) => call.action === 'finish').at(-1);

    it('three Nexts with no connection, then End session: the record holds all five', async () => {
      jest.useFakeTimers();
      const net = connection();
      const { fetchMock } = await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await tap('Next block');
      await tap('Next block');
      await tap('Next block');
      await tap('End session...');
      expect(ticks()).toEqual([true, true, true, true, true]);
      await tap('Record as completed');
      net.state.online = true;
      await wait(RESEND_MS * 6);
      expect(lastFinish(fetchMock)).toEqual(expect.objectContaining({ run_state: 'completed', blocks_done: ['blk-1', 'blk-2', 'blk-3', 'blk-4', 'blk-5'] }));
    });

    it('a kept jump from 2 to 5 sends 1, 2 and 5', async () => {
      jest.useFakeTimers();
      const net = connection();
      const { fetchMock } = await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      // From blk-2 the Go buttons are for blk-1, blk-3, blk-4 and blk-5: the last is blk-5.
      await act(async () => {
        const go = screen.getAllByRole('button', { name: 'Go to this block' });
        fireEvent.click(go[go.length - 1]);
        await jest.advanceTimersByTimeAsync(0);
      });
      await tap('End session...');
      expect(ticks()).toEqual([true, true, false, false, true]);
      await tap('Record as completed');
      net.state.online = true;
      await wait(RESEND_MS * 6);
      expect(lastFinish(fetchMock)).toEqual(expect.objectContaining({ blocks_done: ['blk-1', 'blk-2', 'blk-5'] }));
    });

    it('a kept jump from 2 to 5 that lands is a move made here: 3 and 4 stay unticked', async () => {
      jest.useFakeTimers();
      const net = connection();
      await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await act(async () => {
        const go = screen.getAllByRole('button', { name: 'Go to this block' });
        fireEvent.click(go[go.length - 1]);
        await jest.advanceTimersByTimeAsync(0);
      });
      await tap('End session...');
      expect(ticks()).toEqual([true, true, false, false, true]);
      net.state.online = true;
      await wait(RESEND_MS * 3);
      expect(screen.queryByText(WAITING_WORDS)).toBeNull();
      expect(ticks()).toEqual([true, true, false, false, true]);
    });

    it('a kept move that is refused takes its tick away', async () => {
      jest.useFakeTimers();
      const net = connection();
      net.state.refuse.add('blk-3');
      await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await tap('Next block');
      await tap('End session...');
      expect(ticks()).toEqual([true, true, true, false, false]);
      net.state.online = true;
      await wait(RESEND_MS * 3);
      expect(ticks()).toEqual([true, true, false, false, false]);
    });

    it('a kept finish behind a kept move that is refused does not record that move\'s block', async () => {
      jest.useFakeTimers();
      const net = connection();
      net.state.refuse.add('blk-3');
      const { fetchMock } = await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await tap('Next block');
      await tap('End session...');
      expect(ticks()).toEqual([true, true, true, false, false]);
      await tap('Record as completed');
      net.state.online = true;
      await wait(RESEND_MS * 6);
      expect(lastFinish(fetchMock)).toEqual(expect.objectContaining({ run_state: 'completed', blocks_done: ['blk-1', 'blk-2'] }));
    });

    it('a block the coach ticked stays in a kept finish even when the kept move to it is refused', async () => {
      jest.useFakeTimers();
      const net = connection();
      net.state.refuse.add('blk-3');
      const { fetchMock } = await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await tap('Next block');
      await tap('End session...');
      // The coach ticks block 4 and unticks and ticks block 3 again: both are the coach's own.
      fireEvent.click(screen.getByRole('checkbox', { name: /Block 4/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: /Block 3/ }));
      fireEvent.click(screen.getByRole('checkbox', { name: /Block 3/ }));
      await tap('Record as completed');
      net.state.online = true;
      await wait(RESEND_MS * 6);
      expect(lastFinish(fetchMock)).toEqual(expect.objectContaining({ blocks_done: ['blk-1', 'blk-2', 'blk-3', 'blk-4'] }));
    });

    it('no gap: a saved kept jump keeps its tick while its answer is still being read', async () => {
      jest.useFakeTimers();
      const net = connection();
      let answered = false;
      const patch = (body: Record<string, unknown>) => {
        const answer = net.patch(body);
        answered = true;
        // The queue reads its copy at once; the console's own read of the run comes 50 ms later.
        const late = {
          ok: answer.ok,
          status: answer.status,
          clone: () => answer,
          json: () => new Promise((resolve) => { setTimeout(() => resolve(answer.json()), 50); }),
        };
        return late as unknown as Response;
      };
      await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch });
      await act(async () => {
        const go = screen.getAllByRole('button', { name: 'Go to this block' });
        fireEvent.click(go[go.length - 1]);
        await jest.advanceTimersByTimeAsync(0);
      });
      await tap('End session...');
      net.state.online = true;
      // Step until the server answers, then 10 ms on: saved, but the run its answer brings is not applied yet.
      for (let step = 0; step < 4000 && !answered; step += 1) await wait(10);
      await wait(10);
      expect(ticks()).toEqual([true, true, false, false, true]);
      await wait(100);
      // The run at block 5 is applied: still the same ticks, and nothing waits.
      expect(waitingLine()).toBeNull();
      expect(ticks()).toEqual([true, true, false, false, true]);
    });

    it('as the kept moves land one by one the ticks stay as they were before they landed', async () => {
      jest.useFakeTimers();
      const net = connection();
      await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: FIVE }), patch: net.patch });
      await tap('Next block');
      await tap('Next block');
      await tap('Next block');
      await tap('End session...');
      const before = ticks();
      expect(before).toEqual([true, true, true, true, true]);
      net.state.online = true;
      const seen: boolean[][] = [];
      for (let step = 0; step < 12; step += 1) {
        await wait(RESEND_MS / 2);
        seen.push(ticks());
      }
      for (const shown of seen) expect(shown).toEqual(before);
      // All three landed: the run on screen is at block 5, and nothing waits.
      expect(screen.queryByText(WAITING_WORDS)).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Go to this block' })).toHaveLength(4);
    });
  });

  // WEEKONE-1 PR c (OVERWATCH on #2754 and #2763): a late Next must not move a class back. Each move
  // carries the step on screen at the tap; the server moves the class only from that step.
  describe('a kept move says the step it was tapped from (WEEKONE-1 PR c)', () => {
    const SEVEN = scriptDetail({ blocks: [1, 2, 3, 4, 5, 6, 7].map((n) => block(`blk-${n}`, n, `Block ${n}`)) });
    /** The server: offline, every send is lost; online, a move lands only from the class's own step. */
    function classServer(start: string) {
      const state = { online: false, current: start, answered: [] as Array<{ to: string; from: unknown; outcome: string }> };
      const patch = (body: Record<string, unknown>) => {
        if (!state.online) throw new TypeError('Failed to fetch');
        const to = String(body.to_block_id);
        const from = body.from_block_id;
        let outcome: string;
        if (state.current === to) outcome = 'already there';
        else if (!('from_block_id' in body) || from === state.current) { state.current = to; outcome = 'moved'; }
        else outcome = 'refused';
        state.answered.push({ to, from, outcome });
        return outcome === 'refused'
          ? jsonResponse({ error: 'SESSION_RUN_MOVED_ELSEWHERE', current_block_id: state.current }, false, 409)
          : jsonResponse({ run: liveRun({ current_block_id: state.current }) });
      };
      const runsGet = () => jsonResponse({ run: liveRun({ current_block_id: state.current }) });
      return { state, patch, runsGet };
    }
    const MOVED = /This move was not made: the class had already moved/;
    const current = () => blockItems().findIndex((item) => item.textContent?.includes('Current'));
    const ticks = () => (screen.getAllByRole('checkbox', { name: /min · / }) as HTMLInputElement[]).map((box) => box.checked);

    it('three Nexts kept with no wifi carry 2, 3 and 4, and all land', async () => {
      jest.useFakeTimers();
      const server = classServer('blk-2');
      await renderKept(liveRun({ current_block_id: 'blk-2' }), { detail: () => jsonResponse({ script: SEVEN }), patch: server.patch, runsGet: server.runsGet });
      await tap('Next block');
      await tap('Next block');
      await tap('Next block');
      server.state.online = true;
      await wait(RESEND_MS * 4);
      expect(server.state.answered).toEqual([
        { to: 'blk-3', from: 'blk-2', outcome: 'moved' },
        { to: 'blk-4', from: 'blk-3', outcome: 'moved' },
        { to: 'blk-5', from: 'blk-4', outcome: 'moved' },
      ]);
      expect(current()).toBe(4);
      expect(screen.queryByText(MOVED)).toBeNull();
    });

    it('the mixed queue: on step 4, three kept Nexts, the other device on 6: refused, already there, lands on 7; said once', async () => {
      jest.useFakeTimers();
      const server = classServer('blk-4');
      await renderKept(liveRun({ current_block_id: 'blk-4' }), { detail: () => jsonResponse({ script: SEVEN }), patch: server.patch, runsGet: server.runsGet });
      await tap('Next block');
      await tap('Next block');
      await tap('Next block');
      // The other device moves the class from 4 to 6 meanwhile.
      server.state.current = 'blk-6';
      server.state.online = true;
      await wait(RESEND_MS * 6);
      // Each answered once: the refused one is never sent again, and the taps behind it are still tried.
      expect(server.state.answered).toEqual([
        { to: 'blk-5', from: 'blk-4', outcome: 'refused' },
        { to: 'blk-6', from: 'blk-5', outcome: 'already there' },
        { to: 'blk-7', from: 'blk-6', outcome: 'moved' },
      ]);
      expect(server.state.current).toBe('blk-7');
      expect(current()).toBe(6);
      expect(screen.getAllByText(MOVED)).toHaveLength(1);
      expect(screen.getByText(MOVED).textContent).toBe('This move was not made: the class had already moved to Block 6 on another screen.');
      expect(waitingLine()).toBeNull();
    });

    // OVERWATCH on #2763 (7687669631): the queue does not wait for the read that follows a refusal.
    // Held until tap 3 has landed, the read must not put the screen back, and the line names the
    // step the other screen moved the class to, not this tablet's own later move.
    it.each(['blk-6', 'blk-7'])('the mixed queue with the read held until tap 3 has landed, answering %s: the screen ends on 7 and the line names Block 6', async (readAnswer) => {
      jest.useFakeTimers();
      const server = classServer('blk-4');
      const held: Array<() => void> = [];
      const runsGet = () => new Promise<Response>((resolve) => {
        held.push(() => resolve(jsonResponse({ run: liveRun({ current_block_id: readAnswer }) })));
      });
      await renderKept(liveRun({ current_block_id: 'blk-4' }), { detail: () => jsonResponse({ script: SEVEN }), patch: server.patch, runsGet });
      await tap('Next block');
      await tap('Next block');
      await tap('Next block');
      server.state.current = 'blk-6';
      server.state.online = true;
      await wait(RESEND_MS * 6);
      expect(server.state.answered.map((answer) => answer.outcome)).toEqual(['refused', 'already there', 'moved']);
      expect(server.state.current).toBe('blk-7');
      expect(current()).toBe(6);
      expect(held.length).toBeGreaterThan(0);
      // Tap 3 has landed; now the read is served.
      await act(async () => {
        for (const release of held.splice(0)) release();
        await jest.advanceTimersByTimeAsync(0);
      });
      await wait(RESEND_MS);
      expect(current()).toBe(6);
      expect(screen.getAllByText(MOVED)).toHaveLength(1);
      expect(screen.getByText(MOVED).textContent).toBe('This move was not made: the class had already moved to Block 6 on another screen.');
    });

    it('a refused kept move whose read finds the class moved on again shows the read\'s step and still names the refusal\'s', async () => {
      jest.useFakeTimers();
      const server = classServer('blk-4');
      await renderKept(liveRun({ current_block_id: 'blk-4' }), {
        detail: () => jsonResponse({ script: SEVEN }),
        patch: server.patch,
        // The other screen has moved the class on again, from 6 to 7, by the time the read is served.
        runsGet: () => jsonResponse({ run: liveRun({ current_block_id: 'blk-7' }) }),
      });
      await tap('Next block');
      server.state.current = 'blk-6';
      server.state.online = true;
      await wait(RESEND_MS * 3);
      expect(server.state.answered).toEqual([{ to: 'blk-5', from: 'blk-4', outcome: 'refused' }]);
      expect(current()).toBe(6);
      expect(screen.getByText(MOVED).textContent).toBe('This move was not made: the class had already moved to Block 6 on another screen.');
    });

    it('a refused kept move loses its tick; one answered "already there" keeps it', async () => {
      jest.useFakeTimers();
      const server = classServer('blk-3');
      await renderKept(liveRun({ current_block_id: 'blk-3' }), { detail: () => jsonResponse({ script: SEVEN }), patch: server.patch, runsGet: server.runsGet });
      await tap('Next block');
      await tap('End session...');
      expect(ticks()).toEqual([true, true, true, true, false, false, false]);
      // The other device took the class back to step 1: the kept Next from 3 is refused.
      server.state.current = 'blk-1';
      server.state.online = true;
      await wait(RESEND_MS * 3);
      expect(server.state.answered).toEqual([{ to: 'blk-4', from: 'blk-3', outcome: 'refused' }]);
      expect(ticks()).toEqual([true, true, true, false, false, false, false]);
    });

    it('a kept move answered "already there" keeps its tick and moves nothing', async () => {
      jest.useFakeTimers();
      const server = classServer('blk-3');
      await renderKept(liveRun({ current_block_id: 'blk-3' }), { detail: () => jsonResponse({ script: SEVEN }), patch: server.patch, runsGet: server.runsGet });
      await act(async () => {
        const go = screen.getAllByRole('button', { name: 'Go to this block' });
        fireEvent.click(go[go.length - 1]);
        await jest.advanceTimersByTimeAsync(0);
      });
      await tap('End session...');
      server.state.current = 'blk-7';
      server.state.online = true;
      await wait(RESEND_MS * 3);
      expect(server.state.answered).toEqual([{ to: 'blk-7', from: 'blk-3', outcome: 'already there' }]);
      expect(ticks()).toEqual([true, true, true, false, false, false, true]);
      expect(screen.queryByText(MOVED)).toBeNull();
    });
  });

  it('the console asks who is signed in when it opens', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {});
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/pilot/auth/session'))).toBe(true);
  });

  it('a pause whose send is lost is kept, named while it waits, resent with the queue\'s signal, and lands once', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) });
      },
    });
    await tap('Pause session');
    expect(within(waitingLine() as HTMLElement).getByText('Pause session')).toBeInTheDocument();
    expect(screen.queryByText('PAUSED')).not.toBeInTheDocument();
    // The controls are free again, and the next tap works from what was asked: Resume, described by
    // the line that says the pause is not saved yet.
    expect(screen.getByRole('button', { name: 'Next block' })).not.toBeDisabled();
    const line = screen.getByText(/^Not saved yet: Pause session\./);
    expect(screen.getByRole('button', { name: 'Resume session' })).toHaveAttribute('aria-describedby', line.id);

    await wait(RESEND_MS);
    expect(patchCalls(fetchMock)).toEqual([{ action: 'pause' }, { action: 'pause' }]);
    // The save's own key, the same on the resend (OVERWATCH 7170099938).
    const keys = patchKeys(fetchMock);
    expect(typeof keys[0]).toBe('string');
    expect(keys[1]).toBe(keys[0]);
    for (const signal of signalsTo(fetchMock, isRunPatch)) expect(signal).toBeInstanceOf(AbortSignal);
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    expect(waitingLine()).toBeNull();
  });

  it('a correction while a save waits works from what was asked: Allow on a TV on, then off', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await tap('Allow on a TV', 'switch');
    await tap('Allow on a TV', 'switch');
    expect(patchCalls(fetchMock)).toEqual([{ action: 'show_on_wall', show: true }]);
    expect(within(waitingLine() as HTMLElement).getByText('Allow on a TV: on')).toBeInTheDocument();
    expect(within(waitingLine() as HTMLElement).getByText('Allow on a TV: off')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'false');
  });

  it('a yes that does not carry the run proves nothing: the pause stays kept and is sent again', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        return sends === 1 ? jsonResponse({}) : jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) });
      },
    });
    await tap('Pause session');
    expect(within(waitingLine() as HTMLElement).getByText('Pause session')).toBeInTheDocument();
    await wait(RESEND_MS);
    expect(patchCalls(fetchMock)).toHaveLength(2);
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
  });

  it('a 429 is "not now", not "no": the pause is kept and sent again', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        return sends === 1 ? jsonResponse({ error: 'RATE_LIMITED' }, false, 429) : jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }) });
      },
    });
    await tap('Pause session');
    expect(screen.queryByRole('alert')).toBeNull();
    await wait(RESEND_MS);
    expect(patchCalls(fetchMock)).toHaveLength(2);
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
  });

  it('a refused first send is not resent, and its words are on the console, not in the page\'s list', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => jsonResponse({ error: 'SESSION_SCRIPT_RUN_BLOCK_NOT_IN_SCRIPT' }, false, 422),
    });
    await tap('Next block');
    expect(screen.getByRole('alert').textContent).not.toBe('');
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    await wait(RESEND_MS * 3);
    expect(patchCalls(fetchMock)).toHaveLength(1);
  });

  it('a resend of a send that landed is answered as replayed: saved with the run it names, never failed (condition 2)', async () => {
    jest.useFakeTimers();
    let sends = 0;
    let reads = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x' }), replayed: true });
      },
      runsGet: () => {
        reads += 1;
        return jsonResponse({ run: liveRun() });
      },
    });
    await tap('Pause session');
    await wait(RESEND_MS);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    expect(patchKeys(fetchMock)[1]).toBe(patchKeys(fetchMock)[0]);
    expect(reads).toBe(0);
  });

  it('a resend of a live action that landed, answered with no run because the session has ended since, is saved and the console resyncs', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { onRunGone } = await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: null, replayed: true });
      },
      runsGet: () => jsonResponse({ run: null }),
    });
    await tap('Pause session');
    await wait(RESEND_MS);
    expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    expect(screen.queryByText(UNKNOWN_WORDS)).toBeNull();
  });

  it('a refused RESEND not decided by its key says the outcome is not known, on the console, and reads nothing to decide it', async () => {
    jest.useFakeTimers();
    let sends = 0;
    let reads = 0;
    await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ error: 'SESSION_SCRIPT_RUN_ALREADY_PAUSED' }, false, 409);
      },
      runsGet: () => {
        reads += 1;
        return jsonResponse({}, false, 500);
      },
    });
    await tap('Pause session');
    await wait(RESEND_MS);
    expect(screen.getByRole('alert').textContent).toContain('Pause session: the server refused it when it was sent again and could not be checked');
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    expect(reads).toBe(0);
  });

  // OVERWATCH 7170099938 (Codex P2 4698738015): another tab or device makes the same change while the
  // first send's answer is lost. The server shows the state this save asked for, but that is not this
  // save landing: the resend is decided by its own key, so it is never read as saved from that state.
  describe('another tab or device makes the same change in between: decided by the key, never by the state', () => {
    const SAME_CHANGE: Array<[string, () => Promise<void>, Partial<LiveSessionScriptRun>]> = [
      ['advance', async () => tap('Next block'), { current_block_id: 'blk-3' }],
      ['pause', async () => tap('Pause session'), { is_paused: true, paused_at: 'x' }],
      ['show_on_wall', async () => tap('Allow on a TV', 'switch'), { show_on_wall: true }],
    ];

    it.each(SAME_CHANGE)('%s: a resend refused before its key is looked up is not known, not saved', async (_action, act1, same) => {
      jest.useFakeTimers();
      let sends = 0;
      let reads = 0;
      await renderKept(liveRun(), {
        patch: () => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          // Refused before the run's key is looked up (the route's role gate, say).
          return jsonResponse({ error: 'FORBIDDEN' }, false, 403);
        },
        // The other device's change: the run shows what this save asked.
        runsGet: () => {
          reads += 1;
          return jsonResponse({ run: liveRun(same) });
        },
      });
      await act1();
      await wait(RESEND_MS);
      expect(screen.getByRole('alert').textContent).toMatch(/the server refused it when it was sent again and could not be checked, so it is not known/);
      expect(reads).toBe(0);
    });

    it('resume: a resend refused before its key is looked up is not known, not saved', async () => {
      jest.useFakeTimers();
      let sends = 0;
      let reads = 0;
      await renderKept(liveRun({ is_paused: true, paused_at: 'x' }), {
        patch: () => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          return jsonResponse({ error: 'FORBIDDEN' }, false, 403);
        },
        runsGet: () => {
          reads += 1;
          return jsonResponse({ run: liveRun() });
        },
      });
      await tap('Resume session');
      await wait(RESEND_MS);
      expect(screen.getByRole('alert').textContent).toContain('Resume session: the server refused it when it was sent again and could not be checked');
      expect(reads).toBe(0);
    });

    it('finish: another device finished the run the same way, the resend is refused as no longer live, and this console never claims the finish', async () => {
      jest.useFakeTimers();
      let sends = 0;
      let settledReads = 0;
      const { onSettled, onRunGone } = await renderKept(liveRun(), {
        patch: () => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          // The key was never recorded: refused after the lookup, so this finish never landed.
          return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
        },
        // The other device's finish, the same outcome this one asked.
        finishedGet: () => {
          settledReads += 1;
          return jsonResponse({ runs: [{ run_id: 'ssrun_1', script_id: 'scr-friday', run_state: 'completed' }] });
        },
        runsGet: () => jsonResponse({ run: null }),
      });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Slip line clicked.' } });
      await tap('Record as completed');
      await wait(RESEND_MS);
      expect(onSettled).not.toHaveBeenCalled();
      expect(settledReads).toBe(0);
      // The words were never saved: the console keeps them, the form open and not locked (no finish is
      // in hand behind the line), until "Close this screen" (OVERWATCH comment 7701544713 on #2783).
      expect(onRunGone).not.toHaveBeenCalled();
      expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
      expect(screen.getByLabelText('What worked')).toHaveValue('Slip line clicked.');
      expect(screen.getByLabelText('What worked')).not.toHaveAttribute('readonly');
      expect(screen.queryByTestId('finish-fields-locked')).toBeNull();
      // Known not saved, and named in the page's list: what was entered when ending it was not
      // recorded (round 17, reviewers A and B). The notes are not repeated there.
      expect(readSaveQueue().failed).toEqual([{
        label: 'Record as completed',
        words: 'This tap did not end the session: the session had already ended when it reached the server. What was entered with it was not recorded.',
        known: true,
      }]);
      const list = screen.getByText(FAILED_WORDS).closest('[role="alert"]') as HTMLElement;
      expect(list).not.toBeNull();
      expect(list.textContent).not.toContain('Slip line clicked');
      await tap('Close this screen');
      expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
      expect(onSettled).not.toHaveBeenCalled();
    });

    it('finish: refused on its first send because the session had already ended is named in the page\'s list as not saved', async () => {
      jest.useFakeTimers();
      const { onSettled, onRunGone } = await renderKept(liveRun(), {
        patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
        runsGet: () => jsonResponse({ run: null }),
      });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      await tap('Record as abandoned');
      await wait(0);
      expect(onSettled).not.toHaveBeenCalled();
      expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
      expect(readSaveQueue().failed).toEqual([expect.objectContaining({ label: 'Record as abandoned', known: true })]);
    });

    it('finish: a resend refused as not found, before its key is looked up, is named in the page\'s list as not known', async () => {
      jest.useFakeTimers();
      let sends = 0;
      const { onSettled } = await renderKept(liveRun(), {
        patch: () => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          return jsonResponse({ error: 'SESSION_RUN_NOT_FOUND' }, false, 404);
        },
        runsGet: () => jsonResponse({ run: null }),
      });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      await tap('Record as completed');
      await wait(RESEND_MS);
      expect(onSettled).not.toHaveBeenCalled();
      expect(readSaveQueue().failed).toEqual([{
        label: 'Record as completed',
        words: unknownOffPage('Check this session under Finished sessions.'),
        known: false,
      }]);
      expect(screen.getByText(UNKNOWN_WORDS)).toBeInTheDocument();
    });

    it('a pause refused because the session is no longer live is not added to the page\'s list: the console says the session ended', async () => {
      jest.useFakeTimers();
      const { onRunGone } = await renderKept(liveRun(), {
        patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
        runsGet: () => jsonResponse({ run: null }),
      });
      await tap('Pause session');
      await wait(0);
      expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
      expect(readSaveQueue().failed).toEqual([]);
    });

    it('finish: a resend of a finish that landed is answered as replayed with the settled run, and the console settles it', async () => {
      jest.useFakeTimers();
      let sends = 0;
      const { onSettled, onRunGone } = await renderKept(liveRun(), {
        patch: (body) => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' }, replayed: true });
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      await tap('Record as abandoned');
      await wait(RESEND_MS);
      expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ run_state: 'abandoned' }), true);
      expect(onRunGone).not.toHaveBeenCalled();
    });
  });

  it('a run action refused because the session is no longer live reads the server again, as today', async () => {
    jest.useFakeTimers();
    const { onRunGone } = await renderKept(liveRun(), {
      patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
      runsGet: () => jsonResponse({ run: null }),
    });
    await tap('Pause session');
    await wait(0);
    expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
  });

  it('a kept finish locks the controls while it waits, says so, and hands the page the settled run once it lands', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { fetchMock, onSettled, onRunGone } = await renderKept(liveRun(), {
      patch: (body) => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' } });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    expect(screen.getByText('Ending this session is not saved yet. This page keeps sending it, and it cannot be taken back.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record as completed' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeDisabled();
    await wait(RESEND_MS);
    expect(patchCalls(fetchMock).filter((body) => body.action === 'finish')).toHaveLength(2);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ run_state: 'completed' }), true);
    expect(onRunGone).not.toHaveBeenCalled();
  });

  // FLOOR-1 (27D-F3): refused inside the transaction that would record the key, so it never landed.
  it('a kept finish refused for someone the list did not show is not resent and not left unknown: the list is read again and names them', async () => {
    jest.useFakeTimers();
    const ADA = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
    let reads = 0;
    const { fetchMock, onSettled } = await renderKept(liveRun(), {
      presence: () => {
        reads += 1;
        return jsonResponse(reads === 1 ? { present: [], gym: [ADA] } : { present: [{ ...ADA, marked_at: '2026-08-14T22:09:00.000Z' }], gym: [ADA] });
      },
      patch: () => jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-1'] }, false, 409),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(0);
    expect(onSettled).not.toHaveBeenCalled();
    expect(screen.getByTestId('levels-not-shown')).toHaveTextContent('Ada Reyes is marked here and this list had not shown them.');
    expect(screen.getByLabelText('Contact level: Ada Reyes')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/not known|SESSION_RUN_PRESENT_NOT_SHOWN/);
    await wait(RESEND_MS * 2);
    expect(patchCalls(fetchMock).filter((body) => body.action === 'finish')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Record as completed' })).toBeEnabled();
  });

  // Lane SP14 (reviewer on 5556e84): a kept finish for the run this console had before it took
  // another over in place is handed over as not this console's run, at once; the page must not wait
  // for onRunChange to know it. The console goes on with its run.
  it('a kept finish that lands after the console took another run over in place is handed over as not its current run', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const { onSettled, onRunGone } = await renderKept(liveRun(), {
      patch: (body) => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' } });
      },
      runsGet: () => jsonResponse({ run: liveRun({ run_id: 'ssrun_2' }) }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    expect(sends).toBe(1);
    // The round clock's read finds ssrun_1 no longer live; the console asks what is and takes ssrun_2.
    const answered = global.fetch as jest.Mock;
    let refused = false;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (!refused && String(input).endsWith('/runs/ssrun_1/timer')) {
        refused = true;
        return Promise.resolve(jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409));
      }
      return answered(input, init);
    }) as unknown as typeof fetch;
    await wait(10_500);
    expect(refused).toBe(true);
    // It asked what is live and now reads ssrun_2's own clock.
    const since = (global.fetch as jest.Mock).mock.calls.map(([url, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${String(url)}`);
    expect(since).toContain('GET /api/pilot/session-scripts/runs');
    expect(since).toContain('GET /api/pilot/session-scripts/runs/ssrun_2/timer');
    // ssrun_1's kept finish is sent again and lands: not the run this console is on.
    await wait(RESEND_MS);
    expect(sends).toBe(2);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ run_id: 'ssrun_1', run_state: 'completed' }), false);
    expect(onRunGone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeEnabled();
  });

  it('the intervention log is kept with its pair key and the account that made it, named without the athlete, resent with the same key, and logged once', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        if (posts === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    const line = waitingLine() as HTMLElement;
    expect(within(line).getByText('Intervention log: Round-3 endurance block')).toBeInTheDocument();
    expect(line).not.toHaveTextContent('Jordan');
    expect(screen.getByText('One intervention is not saved yet. This page keeps sending it while it stays open.')).toBeInTheDocument();
    // Cleared once kept: a second tap is a new choice.
    expect((screen.getByLabelText('Protocol') as HTMLSelectElement).value).toBe('');
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(2);
    expect(posted[0]).toEqual({
      athlete_id: 'ath-1',
      protocol_id: 'proto-1',
      session_run_id: 'ssrun_1',
      request_key: expect.any(String),
      made_by_account_id: 'acct-a',
    });
    expect(posted[1]).toEqual(posted[0]);
    const posts2 = signalsTo(fetchMock, (url, init) => url.includes('/api/pilot/coach/intervention-executions') && init?.method === 'POST');
    for (const signal of posts2) expect(signal).toBeInstanceOf(AbortSignal);
    expect(screen.getByText('logged')).toBeInTheDocument();
    expect(waitingLine()).toBeNull();
  });

  it('the same pair logged twice while the first waits carries the same key: one log, never two (F-135)', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        if (posts === 1) throw new TypeError('Failed to fetch');
        // The server answers every send of one key with the record that key wrote.
        return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    for (let round = 0; round < 2; round += 1) {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
      fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
      await tap('Log intervention');
    }
    // One log will be written, so one is said to wait.
    expect(screen.getByText('One intervention is not saved yet. This page keeps sending it while it stays open.')).toBeInTheDocument();
    await wait(RESEND_MS);
    const keys = new Set(logPostCalls(fetchMock).map((body) => body.request_key));
    // Both saves were sent (the first, resent, then the second), under one key.
    expect(logPostCalls(fetchMock)).toHaveLength(3);
    expect(keys.size).toBe(1);
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  describe('a kept log and what the coach said about its start (SHADOW-LEDGER-1)', () => {
    const LOGGED = { item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } };
    const REUSED = () => jsonResponse({ error: 'used', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, false, 409);
    async function open(logPost: Handlers['logPost'], logGet?: Handlers['logGet']) {
      jest.useFakeTimers();
      const { fetchMock } = await renderKept(liveRun(), { logPost, logGet });
      fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
      await wait(0);
      return fetchMock;
    }
    async function log(when: string, setting = '') {
      const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
      pick('Athlete', 'ath-1');
      pick('Protocol', 'proto-1');
      pick('Setting trained in (optional)', setting);
      pick('When it started (optional)', when);
      await tap('Log intervention');
    }
    /** Lost the first `lost` times, then answered by `then`. */
    const lostThen = (lost: number, then: () => Response) => {
      let posts = 0;
      return () => {
        posts += 1;
        if (posts <= lost) throw new TypeError('Failed to fetch');
        return then();
      };
    };

    it('sent late, "Now" is still the tap, and the setting goes with every send', async () => {
      // The first send did land: the server answers the resend with the record it wrote.
      const fetchMock = await open(lostThen(1, () => jsonResponse({ ...LOGGED, replayed: true })));
      await log('now', 'context:open_floor');
      // Kept: the next log is answered afresh.
      expect((screen.getByLabelText('When it started (optional)') as HTMLSelectElement).value).toBe('');
      await wait(RESEND_MS);
      const [first, resent] = logPostCalls(fetchMock);
      expect(first.started_ms_ago).toBeLessThan(1_000);
      expect(resent.started_ms_ago).toBeGreaterThanOrEqual(RESEND_MS);
      expect(resent.started_ms_ago).toBeLessThan(RESEND_MS + 1_000);
      expect(resent).toMatchObject({ trained_task_context_key: 'context:open_floor', request_key: first.request_key });
      // Its own resend answered with its own record is no news.
      expect(screen.queryByRole('alert')).toBeNull();
    });

    const NO_START = 'The intervention was saved without a start time. You can add it on The Work.';
    const HELD = (actual_start: string | null) => ({ ...LOGGED.item, actual_start });
    /** The tablet's clock is set forward while the log waits; its steady clock is not. */
    const clockForward = (ms: number) => jest.setSystemTime(Date.now() + ms);

    it.each([
      ['ten minutes', 10 * 60 * 1000],
      ['more than a day', 25 * 60 * 60 * 1000],
    ])('the clock moved forward %s while the log waited: sent with no start, never a moved one, and said once it is saved', async (_what, ms) => {
      const fetchMock = await open(lostThen(1, () => jsonResponse({ item: HELD(null) })));
      await log('now');
      clockForward(ms);
      expect(screen.queryByText(NO_START)).toBeNull();
      await wait(RESEND_MS);
      const [first, resent] = logPostCalls(fetchMock);
      expect(first.started_ms_ago).toBeLessThan(1_000);
      expect(resent.started_ms_ago).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent(NO_START);
      expect(screen.getAllByText('logged')).toHaveLength(1);
    });

    it('a day old with the clocks in step is no start either, said in the page\'s list when the panel is closed', async () => {
      const steady = performance.now.bind(performance);
      const fetchMock = await open(lostThen(1, () => jsonResponse({ item: HELD(null) })));
      await log('now');
      await tap('Done logging');
      jest.spyOn(performance, 'now').mockImplementation(() => steady() + 24 * 60 * 60 * 1000);
      clockForward(24 * 60 * 60 * 1000);
      await wait(RESEND_MS);
      expect(logPostCalls(fetchMock).at(-1)?.started_ms_ago).toBeNull();
      // The page's list puts the save's own name before the words.
      expect(screen.getByText(/The intervention was saved without a start time\./)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/start time[^]*Jordan P\./);
    });

    it.each([
      ['the first send had landed with its time', '2026-08-17T00:00:00.000Z', false],
      ['a send without the time had landed', null, true],
    ])('answered with this tap\'s own record, %s: only a missing start is said, and never as already logged', async (_what, actualStart, said) => {
      await open(lostThen(2, () => jsonResponse({ item: HELD(actualStart), replayed: true })));
      await log('now');
      clockForward(60_000);
      await wait(RESEND_MS);
      await wait(RESEND_MS);
      expect(screen.queryByText(/was already logged/)).toBeNull();
      expect(screen.queryByText(NO_START) !== null).toBe(said);
    });

    it('found landed after a refused resend, with no start: said', async () => {
      let key: unknown;
      let posts = 0;
      await open((body) => {
        posts += 1;
        key = body.request_key;
        if (posts <= 2) throw new TypeError('Failed to fetch');
        return jsonResponse({ error: 'FORBIDDEN' }, false, 403);
      }, () => jsonResponse({ items: [{ ...HELD(null), session_run_id: 'ssrun_1', protocol_id: 'proto-1', request_key: key, version: 1, recorded_by_account_id: 'acct-a' }] }));
      await log('now');
      clockForward(60_000);
      await wait(RESEND_MS);
      await wait(RESEND_MS);
      expect(posts).toBe(3);
      expect(screen.getByRole('alert')).toHaveTextContent(NO_START);
    });

    it('a send without the time landed, then the clock is put right and the next send has it again: still said to be missing', async () => {
      await open(lostThen(2, () => jsonResponse({ item: HELD(null), replayed: true })));
      await log('now');
      clockForward(60_000);
      await wait(RESEND_MS);
      clockForward(-60_000);
      await wait(RESEND_MS);
      expect(screen.getByRole('alert')).toHaveTextContent(NO_START);
    });

    it('a start left "Not answered" is never said to be missing, whatever the clocks did', async () => {
      const fetchMock = await open(lostThen(1, () => jsonResponse({ item: HELD(null) })));
      await log('');
      clockForward(60_000);
      await wait(RESEND_MS);
      expect(logPostCalls(fetchMock).at(-1)).not.toHaveProperty('started_ms_ago');
      expect(screen.queryByText(NO_START)).toBeNull();
    });

    it.each([
      ['refused for its other answers', '', 'context:open_floor', REUSED],
      ['answered with the first one\'s record', 'now', '', () => jsonResponse({ ...LOGGED, replayed: true })],
    ])('a second log of the pair, %s: the coach is told, and it is listed once', async (_what, when, setting, second) => {
      let landed = false;
      const fetchMock = await open(lostThen(1, () => {
        if (landed) return second();
        landed = true;
        return jsonResponse(LOGGED);
      }));
      await log('');
      await log(when, setting);
      await wait(RESEND_MS);
      expect(logPostCalls(fetchMock)).toHaveLength(3);
      expect(screen.getByText(/was already logged for Jordan P\. in this session/)).toBeInTheDocument();
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(waitingLine()).toBeNull();
    });

    it('a second log of the pair that says nothing new is the same log, with nothing to tell', async () => {
      let sent = 0;
      await open(lostThen(1, () => {
        sent += 1;
        return jsonResponse(sent === 1 ? LOGGED : { ...LOGGED, replayed: true });
      }));
      await log('');
      await log('');
      await wait(RESEND_MS);
      expect(sent).toBe(2);
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([[true], [false]])('a first send of "Now" is said to be an earlier tap\'s only when the server says its record was there already (%s)', async (replayed) => {
      await open(() => jsonResponse({ item: { ...LOGGED.item, actual_start: '2026-08-17T00:00:00.000Z' }, replayed }));
      await log('now');
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(screen.queryByText(/was already logged for Jordan P\. in this session/) !== null).toBe(replayed);
    });

    it('a "Now" whose first send is lost, after an earlier tap of the pair landed, is said too', async () => {
      let posts = 0;
      await open(() => {
        posts += 1;
        // 1: the first tap, lost. 2: the first tap again, logged. 3: the second tap, lost. 4: the first one's record.
        if (posts === 1 || posts === 3) throw new TypeError('Failed to fetch');
        return jsonResponse(posts === 2 ? LOGGED : { item: { ...LOGGED.item, actual_start: '2026-08-17T00:00:00.000Z' }, replayed: true });
      });
      await log('');
      await log('now');
      await wait(RESEND_MS);
      await wait(RESEND_MS);
      expect(posts).toBe(4);
      expect(screen.getByText(/was already logged for Jordan P\. in this session/)).toBeInTheDocument();
    });

    it.each([
      ['another setting', '', 'context:open_floor', { trained_task_context_key: 'context:session' }, true],
      ['the same setting', '', 'context:open_floor', { trained_task_context_key: 'context:open_floor' }, false],
      ['no start', 'now', '', { actual_start: null }, true],
    ])('answered with a record that holds %s: said only when an answer is missing from it', async (_what, when, setting, held, said) => {
      await open(lostThen(1, () => jsonResponse({ item: { ...LOGGED.item, ...held }, replayed: true })));
      await log(when, setting);
      await wait(RESEND_MS);
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(screen.queryByText(/was already logged for Jordan P\. in this session/) !== null).toBe(said);
    });

    it.each([
      ['its answers were dropped', () => jsonResponse({ item: { ...LOGGED.item, trained_task_context_key: null }, replayed: true }), /was already logged for the same athlete in this session/],
      ['"Now" fell before the session', () => jsonResponse({ error: 'started_ms_ago puts the start before this live session began.' }, false, 400), /"Now" fell before this session began/],
    ])('with the panel closed by then, the page\'s own list says that %s', async (_what, answer, words) => {
      await open(lostThen(1, answer));
      await log('now', 'context:open_floor');
      await tap('Done logging');
      await wait(RESEND_MS);
      expect(screen.getByText(words)).toBeInTheDocument();
      await tap('Log an intervention...');
      expect(screen.queryAllByText(words)).toHaveLength(1);
    });

    it('a "Now" before the session began is said in words in the open panel', async () => {
      await open(() => jsonResponse({ error: 'started_ms_ago puts the start before this live session began.' }, false, 400));
      await log('now');
      expect(screen.getByRole('alert')).toHaveTextContent('"Now" fell before this session began');
    });

    it.each([
      ['says who started it', { started_by_account_id: 'acct-a' }],
      ['is an older one that does not', {}],
    ])('from a server that %s: a reused key whose record was corrected by another account is this tap\'s log, not theirs: said, and not sent again', async (_what, startedBy) => {
      let key: unknown;
      const fetchMock = await open((body) => { key = body.request_key; return REUSED(); }, () => jsonResponse({
        items: [{ ...LOGGED.item, session_run_id: 'ssrun_1', protocol_id: 'proto-1', request_key: key, version: 2, recorded_by_account_id: 'acct-b', ...startedBy }],
      }));
      await log('now');
      await wait(RESEND_MS);
      expect(logPostCalls(fetchMock)).toHaveLength(1);
      expect(screen.getByText(/was already logged for Jordan P\. in this session/)).toBeInTheDocument();
    });

    it('when the record behind a reused key cannot be read, the coach is told to check, not that it was logged', async () => {
      await open(REUSED, () => jsonResponse({}, false, 500));
      await log('now');
      expect(screen.getByRole('alert')).toHaveTextContent('the server could not be checked. Check The Work');
    });

    it('sends every answer, the decision included, with the run, the key and the account', async () => {
      jest.useFakeTimers();
      const { fetchMock } = await renderKept(liveRun(), {
        logPost: () => jsonResponse(LOGGED),
        decisions: () => jsonResponse({ decisions: [{ decision_id: 'd-1', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' }] }),
      });
      fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
      await wait(0);
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
      await wait(0);
      fireEvent.change(screen.getByLabelText('Decision behind this (optional)'), { target: { value: 'd-1' } });
      fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
      fireEvent.change(screen.getByLabelText('Setting trained in (optional)'), { target: { value: 'context:open_sparring' } });
      fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } });
      await tap('Log intervention');
      expect(logPostCalls(fetchMock)).toEqual([{
        athlete_id: 'ath-1', protocol_id: 'proto-1', session_run_id: 'ssrun_1', request_key: expect.any(String), made_by_account_id: 'acct-a',
        trained_task_context_key: 'context:open_sparring', decision_id: 'd-1', started_ms_ago: expect.any(Number),
      }]);
    });

    it('a log whose resend is refused for its other answers is not taken for the one its key names', async () => {
      let key: unknown;
      await open((body) => {
        if (key === undefined) {
          key = body.request_key;
          throw new TypeError('Failed to fetch');
        }
        return REUSED();
      }, () => jsonResponse({
        items: [{ ...LOGGED.item, session_run_id: 'ssrun_1', protocol_id: 'proto-1', request_key: key, version: 2, recorded_by_account_id: 'acct-a' }],
      }));
      await log('now', 'context:open_floor');
      await wait(RESEND_MS);
      expect(screen.getByText(/was already logged for Jordan P\. in this session/)).toBeInTheDocument();
      expect(waitingLine()).toBeNull();
    });
  });

  // #2182: a here tap still waiting is in the box a finish records (Codex P1), while the no-shows offer
  // reads the class again when the server's marks change, that is when a tap lands, not when it is made
  // (round 21, reviewer A).
  it('a here tap still waiting is in the athletes present box; the no-shows offer reads again when the tap lands', async () => {
    jest.useFakeTimers();
    const tied = liveRun({ class_id: 'class-youth' });
    const ada = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
    const ben = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };
    let present = [ada];
    let taps = 0;
    let classReads = 0;
    await renderKept(tied, {
      presence: () => jsonResponse({ present: present.map((athlete) => ({ ...athlete, marked_at: 'x' })), gym: [ada, ben] }),
      presenceTap: () => {
        taps += 1;
        if (taps === 1) throw new TypeError('Failed to fetch');
        present = [ada, ben];
        return jsonResponse({ outcome: 'marked' });
      },
      runsGet: () => {
        classReads += 1;
        return jsonResponse({ run: tied, class: { class_id: 'class-youth', title: 'Youth boxing', start_at: 's', end_at: 'e', status: 'open', no_shows: present.length === 1 ? 1 : 0, no_show_ids: present.length === 1 ? ['ath-2'] : [] } });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await wait(0);
    expect(screen.getByLabelText('Athletes present')).toHaveValue('1');
    // Ben tapped here; the send is lost, so it waits, and the box counts it.
    await tap('Mark here Ben Ortiz');
    expect(screen.getByLabelText('Athletes present')).toHaveValue('2');
    const readsWhileWaiting = classReads;
    // The tap lands: the server's marks change, so the offer reads the class again.
    await wait(RESEND_MS);
    await wait(0);
    expect(taps).toBe(2);
    expect(classReads).toBeGreaterThan(readsWhileWaiting);
    expect(screen.getByLabelText('Athletes present')).toHaveValue('2');
  });

  it('once this console has settled the run, a kept save refused as no longer live leaves the page\'s words, and the page\'s list names it as not saved', async () => {
    jest.useFakeTimers();
    let settled = false;
    let finishes = 0;
    const tied = liveRun({ class_id: 'class-youth' });
    const { onSettled, onRunGone } = await renderKept(tied, {
      patch: (body) => {
        if (body.action === 'finish') {
          finishes += 1;
          if (finishes === 1) throw new TypeError('Failed to fetch');
          settled = true;
          return jsonResponse({ run: { ...tied, run_state: 'completed', ended_at: 'x' } });
        }
        // The no-shows tap, sent after the finish landed.
        return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
      },
      runsGet: () => (settled
        ? jsonResponse({ run: null })
        : jsonResponse({ run: tied, class: { class_id: 'class-youth', title: 'Youth boxing', start_at: 's', end_at: 'e', status: 'open', no_shows: 2, no_show_ids: ['ath-1', 'ath-2'] } })),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(0);
    await tap('Mark all 2 Absent');
    await wait(RESEND_MS);
    await wait(0);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onRunGone).not.toHaveBeenCalled();
    // Round 13, reviewer A: a tap kept behind a finish is never lost without a word.
    expect(readSaveQueue().failed).toEqual([
      { label: 'Mark the no-shows Absent', words: 'Nobody was marked Absent: the session had already ended when it reached the server.', known: true },
    ]);
  });

  it('a refused log RESEND that the ledger shows had landed reads as logged (condition 2), read with the queue\'s signal', async () => {
    jest.useFakeTimers();
    let posts = 0;
    let key: unknown = null;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: (body) => {
        posts += 1;
        key = body.request_key;
        if (posts === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => {
        // Before the refused resend nothing is listed; the landed check finds the log this tap's own key started.
        return jsonResponse({ items: posts < 2 ? [] : [{ execution_id: 'exec-9', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', version: 1, recorded_by_account_id: 'acct-a', request_key: key }] });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    await wait(RESEND_MS);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('logged')).toBeInTheDocument();
    const ledgerReads = signalsTo(fetchMock, (url, init) => url.includes('/api/pilot/coach/intervention-executions?athlete_id=') && init?.method !== 'POST');
    expect(ledgerReads[ledgerReads.length - 1]).toBeInstanceOf(AbortSignal);
  });

  it('two tabs of one account: another tab\'s log of the same pair is never taken for this tap\'s refused RESEND (matched by request key)', async () => {
    jest.useFakeTimers();
    let posts = 0;
    let key: unknown = null;
    await renderKept(liveRun(), {
      logPost: (body) => {
        posts += 1;
        key = body.request_key;
        if (posts === 1) throw new TypeError('Failed to fetch');
        // Not written: the protocol was revised after this tap.
        return jsonResponse({ error: 'This protocol changed since it was loaded.', code: 'RECORD_CHANGED' }, false, 409);
      },
      logGet: () => {
        // By the landed check, the same coach has logged the same pair in another tab: a log of this
        // run, pair and account, under the other tab's own key.
        return jsonResponse({ items: posts < 2 ? [] : [{ execution_id: 'exec-other-tab', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', version: 1, recorded_by_account_id: 'acct-a', request_key: 'other-tab-key' }] });
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    await wait(RESEND_MS);
    expect(posts).toBe(2);
    expect(key).not.toBe('other-tab-key');
    // Said as not logged, with the server's reason, and never listed as this tap's log.
    expect(screen.getByRole('alert')).toHaveTextContent('This protocol changed since it was loaded.');
    expect(screen.queryByText('logged')).toBeNull();
  });

  it('a log under this tap\'s own key that another account wrote (a pair key first sent on today\'s path) is not taken for this tap\'s refused RESEND', async () => {
    jest.useFakeTimers();
    let posts = 0;
    let key: unknown = null;
    await renderKept(liveRun(), {
      logPost: (body) => {
        posts += 1;
        key = body.request_key;
        if (posts === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ error: 'This account cannot log for that athlete.' }, false, 403);
      },
      logGet: () => jsonResponse({ items: posts < 2 ? [] : [{ execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', version: 1, recorded_by_account_id: 'acct-b', request_key: key }] }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    await wait(RESEND_MS);
    expect(posts).toBe(2);
    expect(screen.getByRole('alert')).toHaveTextContent('This account cannot log for that athlete.');
    expect(screen.queryByText('logged')).toBeNull();
  });

  it('signing out drops a kept run action and a kept log: their words leave the page, and neither is resent', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => {
        throw new TypeError('Failed to fetch');
      },
      logPost: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await tap('Pause session');
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    expect(waitingLine()).not.toBeNull();
    await act(async () => {
      clearRoleSession();
    });
    expect(screen.queryByText(WAITING_WORDS)).toBeNull();
    expect(screen.queryByText('Intervention log: Round-3 endurance block')).toBeNull();
    expect(screen.queryByText(/not saved yet/)).toBeNull();
    // With nothing waiting, the next tap works from the run as the server holds it again.
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    await wait(RESEND_MS * 4);
    expect(patchCalls(fetchMock)).toHaveLength(1);
    // The log waited behind the pause (one save at a time) and was dropped unsent.
    expect(logPostCalls(fetchMock)).toHaveLength(0);
  });
  async function logPair() {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
  }

  async function openLog() {
    fireEvent.click(screen.getByRole('button', { name: 'Log an intervention...' }));
    await wait(0);
  }

  // LIVECLASS-1 (OVERWATCH GO on #2783): the class screen while a class is running.
  describe('LIVECLASS-1: the clock after sleep, the logs of this run, and the locked finish', () => {
    const clock = () => screen.getByLabelText('Elapsed delivery time').textContent;
    /** The tablet wakes: the device's clock has moved on with no timer firing, then the page is shown again. */
    async function wake(ms: number) {
      await act(async () => {
        jest.setSystemTime(Date.now() + ms);
        document.dispatchEvent(new Event('visibilitychange'));
        await jest.advanceTimersByTimeAsync(0);
      });
    }
    const never = () => new Promise<Response>(() => {});
    const runLog = (id: string, runId: string, athlete: string, protocol: string, lineage = id) => ({
      execution_id: id, lineage_id: lineage, session_run_id: runId, protocol_id: 'proto-1', athlete_id: 'ath-1',
      athlete_name: athlete, protocol_title: protocol, created_at: '2026-08-17T00:00:00.000Z', version: 1,
    });

    it('the clock after a 10-minute sleep with no timer firing reads ten minutes on, before any read answers', async () => {
      jest.useFakeTimers();
      let reads = 0;
      await renderKept(liveRun({ elapsed_seconds: 125 }), { runsGet: () => { reads += 1; return never(); } });
      expect(clock()).toBe('2:05');
      await wake(600_000);
      expect(clock()).toBe('12:05');
      expect(reads).toBe(1);
    });

    it('asleep while paused: the clock stays at the server\'s frozen reading', async () => {
      jest.useFakeTimers();
      let reads = 0;
      await renderKept(liveRun({ is_paused: true, paused_at: '2026-08-14T22:05:00.000Z', elapsed_seconds: 300 }), {
        runsGet: () => { reads += 1; return never(); },
      });
      await wake(600_000);
      expect(reads).toBe(1);
      expect(clock()).toBe('5:00');
      expect(screen.getByText('PAUSED')).toBeInTheDocument();
    });

    it('waking reads the run again and takes its seconds; a read that lands after a newer answer is dropped', async () => {
      jest.useFakeTimers();
      const releases: ((response: Response) => void)[] = [];
      await renderKept(liveRun({ elapsed_seconds: 125 }), {
        runsGet: () => new Promise<Response>((resolve) => { releases.push(resolve); }),
        patch: () => jsonResponse({ run: liveRun({ is_paused: true, paused_at: 'x', elapsed_seconds: 200 }) }),
      });
      await wake(60_000);
      expect(releases).toHaveLength(1);
      await act(async () => {
        releases[0](jsonResponse({ run: liveRun({ elapsed_seconds: 1000 }) }));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(clock()).toBe('16:40');
      await wake(60_000);
      expect(releases).toHaveLength(2);
      await tap('Pause session');
      expect(clock()).toBe('3:20');
      await act(async () => {
        releases[1](jsonResponse({ run: liveRun({ elapsed_seconds: 9999 }) }));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(clock()).toBe('3:20');
      expect(screen.getByText('PAUSED')).toBeInTheDocument();
    });

    it('waking with typed notes and no live run keeps the console and the notes, stops the clock, and says so', async () => {
      jest.useFakeTimers();
      const onRunGone = jest.fn();
      await renderKept(liveRun({ elapsed_seconds: 125 }), { runsGet: () => jsonResponse({ run: null }) }, { onRunGone });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
      await wake(5_000);
      expect(onRunGone).not.toHaveBeenCalled();
      expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
      expect(screen.queryByText('RUNNING')).toBeNull();
      expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
      expect(clock()).toBe('2:05');
      await wait(5_000);
      expect(clock()).toBe('2:05');
    });

    it('waking with nothing typed and no live run goes the screen\'s own way', async () => {
      jest.useFakeTimers();
      const onRunGone = jest.fn();
      await renderKept(liveRun(), { runsGet: () => jsonResponse({ run: null }) }, { onRunGone });
      await wake(5_000);
      expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
    });

    it('a count stated at Start is not typing: waking with no live run goes the screen\'s own way', async () => {
      jest.useFakeTimers();
      const onRunGone = jest.fn();
      await renderKept(liveRun({ athletes_present: 12 }), { runsGet: () => jsonResponse({ run: null }) }, { onRunGone });
      await wake(5_000);
      expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
    });

    it('waking with a finish in hand and no live run does nothing: the finish\'s own answer says how it ended', async () => {
      jest.useFakeTimers();
      const onRunGone = jest.fn();
      let reads = 0;
      await renderKept(liveRun(), {
        patch: () => { throw new TypeError('Failed to fetch'); },
        runsGet: () => { reads += 1; return jsonResponse({ run: reads === 1 ? liveRun() : null }); },
      }, { onRunGone });
      // Woken once with no finish in hand: the run is read.
      await wake(5_000);
      expect(reads).toBe(1);
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      await tap('Record as completed');
      await wake(5_000);
      expect(reads).toBe(1);
      expect(onRunGone).not.toHaveBeenCalled();
      expect(screen.queryByTestId('run-not-live-here')).toBeNull();
    });

    describe('while "no longer live" shows (OVERWATCH on #2783)', () => {
      const ada = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
      const ben = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };
      const presence = () => jsonResponse({ present: [{ ...ada, marked_at: 'x' }], gym: [ada, ben] });
      const sends = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([, init]) => {
        const method = (init as RequestInit | undefined)?.method ?? 'GET';
        return method !== 'GET';
      }).length;

      it('typed notes and no live run: End session, Next block and a mark send nothing, and the words stay', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        const { fetchMock } = await renderKept(liveRun(), { presence, runsGet: () => jsonResponse({ run: null }) }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await wake(5_000);
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        const before = sends(fetchMock);
        await tap('Record as completed');
        await tap('Next block');
        await tap('Mark here Ben Ortiz');
        await wait(RESEND_MS * 2);
        expect(sends(fetchMock)).toBe(before);
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
      });

      it('words kept behind a closed End session form are shown when the line comes', async () => {
        jest.useFakeTimers();
        await renderKept(liveRun(), { runsGet: () => jsonResponse({ run: null }) });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await tap('Keep delivering');
        expect(screen.queryByLabelText('What worked')).toBeNull();
        await wake(5_000);
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
      });

      it('"Close this screen" reads again and closes the console', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        await renderKept(liveRun(), { runsGet: () => jsonResponse({ run: null }) }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await wake(5_000);
        expect(onRunGone).not.toHaveBeenCalled();
        await tap('Close this screen');
        expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
      });

      it('"Close this screen" whose read fails: the screen stays and says so', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let reads = 0;
        await renderKept(liveRun(), {
          runsGet: () => { reads += 1; return reads === 1 ? jsonResponse({ run: null }) : jsonResponse({}, false, 500); },
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await wake(5_000);
        await tap('Close this screen');
        expect(reads).toBe(2);
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent(RUN_NOT_LIVE_CLOSE_UNREAD);
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
      });

      it('a kept tap refused as no longer live while the line shows leaves the words', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let taps = 0;
        await renderKept(liveRun(), {
          presence,
          presenceTap: () => {
            taps += 1;
            if (taps === 1) throw new TypeError('Failed to fetch');
            return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
          },
          runsGet: () => jsonResponse({ run: null }),
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await tap('Mark here Ben Ortiz');
        await wake(5_000);
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        await wait(RESEND_MS);
        await wait(0);
        expect(taps).toBe(2);
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
      });

      it('"Close this screen" whose read hangs: after 10 seconds the screen stays, says so, and Close works again', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let reads = 0;
        await renderKept(liveRun(), {
          runsGet: (init) => {
            reads += 1;
            if (reads === 2) {
              // Cut off when the read's signal aborts, as fetch does.
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
              });
            }
            return jsonResponse({ run: null });
          },
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await wake(5_000);
        await tap('Close this screen');
        await wait(9_000);
        expect(screen.queryByRole('alert')).toBeNull();
        await wait(1_000);
        expect(screen.getByRole('alert')).toHaveTextContent(RUN_NOT_LIVE_CLOSE_UNREAD);
        expect(onRunGone).not.toHaveBeenCalled();
        await tap('Close this screen');
        expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
      });

      it('a kept tap refused while the line shows and another run is live: that run is not taken over, the words stay', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let taps = 0;
        await renderKept(liveRun(), {
          presence,
          presenceTap: () => {
            taps += 1;
            if (taps === 1) throw new TypeError('Failed to fetch');
            return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
          },
          runsGet: () => jsonResponse({ run: liveRun({ run_id: 'ssrun_2' }) }),
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await tap('Mark here Ben Ortiz');
        await wake(5_000);
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        await wait(RESEND_MS);
        await wait(0);
        expect(taps).toBe(2);
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        // Close is still the way out: it shows the run that is live.
        await tap('Close this screen');
        expect(screen.queryByTestId('run-not-live-here')).toBeNull();
        expect(onRunGone).not.toHaveBeenCalled();
      });

      // LIVECLASS-1 PR b (OVERWATCH comment 7701544713 on #2783): typed words also stay when the tablet
      // is awake and a press or a read finds the run no longer live.
      const refusedAwake: { name: string; typedThenPress: () => Promise<void>; bareThenPress: () => Promise<void> }[] = [
        {
          name: 'Next block',
          typedThenPress: async () => { await tap('Keep delivering'); await tap('Next block'); },
          bareThenPress: async () => { await tap('Next block'); },
        },
        {
          name: 'Record as completed',
          typedThenPress: async () => { await tap('Record as completed'); },
          bareThenPress: async () => { fireEvent.click(screen.getByRole('button', { name: 'End session...' })); await tap('Record as completed'); },
        },
        {
          name: 'the round timer\'s own read',
          typedThenPress: async () => { await tap('Keep delivering'); await timerRefused(); },
          bareThenPress: async () => { await timerRefused(); },
        },
      ];
      async function timerRefused() {
        const answered = global.fetch as jest.Mock;
        let refused = false;
        global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
          if (!refused && String(input).endsWith('/runs/ssrun_1/timer')) {
            refused = true;
            return Promise.resolve(jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409));
          }
          return answered(input, init);
        }) as unknown as typeof fetch;
        await wait(10_500);
        expect(refused).toBe(true);
      }
      const refusedHandlers = () => ({
        patch: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
        runsGet: () => jsonResponse({ run: null }),
      });

      for (const press of refusedAwake) {
        it(`awake, typed words, ${press.name} finds no live run: the line shows, the form is open with the words, and only Close closes it`, async () => {
          jest.useFakeTimers();
          const onRunGone = jest.fn();
          const { onSettled } = await renderKept(liveRun(), refusedHandlers(), { onRunGone });
          fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
          fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
          await press.typedThenPress();
          await wait(0);
          expect(onRunGone).not.toHaveBeenCalled();
          expect(onSettled).not.toHaveBeenCalled();
          expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
          expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
          // No finish is in hand behind the line: the fields are not locked.
          expect(screen.getByLabelText('What worked')).not.toHaveAttribute('readonly');
          expect(screen.queryByTestId('finish-fields-locked')).toBeNull();
          await tap('Close this screen');
          expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
        });

        it(`awake, nothing typed, ${press.name} finds no live run: the screen closes as before`, async () => {
          jest.useFakeTimers();
          const onRunGone = jest.fn();
          await renderKept(liveRun(), refusedHandlers(), { onRunGone });
          await press.bareThenPress();
          await wait(0);
          expect(onRunGone).toHaveBeenCalledWith(RUN_GONE);
        });
      }

      it('a kept finish still in hand: another read finding no live run puts no line over it, and the finish answers for itself', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let sends = 0;
        const { onSettled } = await renderKept(liveRun(), {
          patch: (body) => {
            sends += 1;
            if (sends === 1) throw new TypeError('Failed to fetch');
            return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' }, replayed: true });
          },
          runsGet: () => jsonResponse({ run: null }),
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await tap('Record as completed');
        // The first send landed but its answer was lost; before the resend, the round timer's read is refused.
        await timerRefused();
        expect(sends).toBe(1);
        expect(screen.queryByTestId('run-not-live-here')).toBeNull();
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByTestId('finish-fields-locked')).toBeInTheDocument();
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
        await wait(RESEND_MS);
        await wait(0);
        expect(sends).toBe(2);
        expect(onSettled).toHaveBeenCalled();
        expect(onRunGone).not.toHaveBeenCalled();
      });

      it('awake, typed words, a kept tap refused as no longer live: the line shows and the words stay', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        let taps = 0;
        await renderKept(liveRun(), {
          presence,
          presenceTap: () => {
            taps += 1;
            if (taps === 1) throw new TypeError('Failed to fetch');
            return jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409);
          },
          runsGet: () => jsonResponse({ run: null }),
        }, { onRunGone });
        fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
        fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Jab drills landed' } });
        await tap('Mark here Ben Ortiz');
        await tap('Keep delivering');
        await wait(RESEND_MS);
        await wait(0);
        expect(taps).toBe(2);
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TYPED);
        expect(screen.getByLabelText('What worked')).toHaveValue('Jab drills landed');
      });

      it('nothing typed, only kept taps waiting: the console stays and says the taps are still being sent', async () => {
        jest.useFakeTimers();
        const onRunGone = jest.fn();
        await renderKept(liveRun(), {
          presence,
          presenceTap: () => { throw new TypeError('Failed to fetch'); },
          runsGet: () => jsonResponse({ run: null }),
        }, { onRunGone });
        await tap('Mark here Ben Ortiz');
        await wake(5_000);
        expect(onRunGone).not.toHaveBeenCalled();
        expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE_TAPS);
      });
    });

    it('a reload shows the logs of this run, by anyone, and no other run\'s', async () => {
      jest.useFakeTimers();
      const urls: string[] = [];
      await renderKept(liveRun(), {
        runLogGet: (url) => {
          urls.push(url);
          return jsonResponse({ items: [
            runLog('exec-a', 'ssrun_1', 'Jordan P.', 'Round-3 endurance block'),
            runLog('exec-b', 'ssrun_2', 'Sam Q.', 'Other run protocol'),
          ] });
        },
      });
      await openLog();
      expect(urls[0]).toContain('/api/pilot/coach/intervention-executions?session_run_id=ssrun_1');
      expect(screen.getAllByText('logged')).toHaveLength(1);
      expect(screen.getByText('Round-3 endurance block', { selector: 'span' })).toBeInTheDocument();
      expect(screen.queryByText('Other run protocol')).toBeNull();
    });

    it('a kept log the server returns first shows once, and still once after it lands', async () => {
      jest.useFakeTimers();
      let posts = 0;
      let landed = false;
      await renderKept(liveRun(), {
        logPost: () => {
          posts += 1;
          if (posts === 1) throw new TypeError('Failed to fetch');
          return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' }, replayed: true });
        },
        runLogGet: () => jsonResponse({ items: landed ? [runLog('exec-2', 'ssrun_1', 'Jordan P.', 'Round-3 endurance block', 'exec-1')] : [] }),
      });
      await openLog();
      await logPair();
      expect(screen.queryAllByText('logged')).toHaveLength(0);
      // It lands on the server (and is corrected there) before this tablet hears; the page is shown again.
      landed = true;
      await wake(2_000);
      expect(screen.getAllByText('logged')).toHaveLength(1);
      await wait(RESEND_MS);
      expect(posts).toBe(2);
      expect(screen.getAllByText('logged')).toHaveLength(1);
    });

    it('a failed read of this run\'s logs says so and never stops a log', async () => {
      jest.useFakeTimers();
      await renderKept(liveRun(), { runLogGet: () => jsonResponse({}, false, 500) });
      await openLog();
      expect(screen.getByTestId('run-logs-unread')).toHaveTextContent(RUN_LOGS_UNREAD);
      await logPair();
      expect(screen.getAllByText('logged')).toHaveLength(1);
    });

    it('a 2xx whose body is not the list is a failed read, never an empty one', async () => {
      jest.useFakeTimers();
      const notJson = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response;
      for (const answer of [() => notJson, () => jsonResponse({}), () => jsonResponse(null)]) {
        await renderKept(liveRun(), { runLogGet: answer });
        await openLog();
        expect(screen.getByTestId('run-logs-unread')).toHaveTextContent(RUN_LOGS_UNREAD);
        cleanup();
      }
    });

    it('a read whose body hangs past 10 seconds is a failed read', async () => {
      jest.useFakeTimers();
      // The body is cut off when the read's signal aborts, as fetch does.
      const hanging = (_url: string, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () => new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      }) as unknown as Response;
      await renderKept(liveRun(), { runLogGet: hanging });
      await openLog();
      expect(screen.queryByTestId('run-logs-unread')).toBeNull();
      await wait(9_000);
      expect(screen.queryByTestId('run-logs-unread')).toBeNull();
      await wait(1_000);
      expect(screen.getByTestId('run-logs-unread')).toHaveTextContent(RUN_LOGS_UNREAD);
    });

    it('the finish fields are locked while a finish is kept, and open again after a refusal with the words still there', async () => {
      jest.useFakeTimers();
      let sends = 0;
      await renderKept(liveRun(), {
        patch: () => {
          sends += 1;
          if (sends === 1) throw new TypeError('Failed to fetch');
          return jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: [] }, false, 409);
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
      fireEvent.change(screen.getByLabelText('What worked'), { target: { value: 'Good footwork' } });
      await tap('Record as completed');
      const note = screen.getByLabelText('What worked');
      expect(note).toHaveAttribute('readonly');
      expect(note).not.toBeDisabled();
      expect(screen.getByLabelText('Athletes present')).toHaveAttribute('readonly');
      expect(screen.getByLabelText('Contact level reached')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId('finish-fields-locked')).toHaveTextContent(FINISH_FIELDS_LOCKED);
      const reset = screen.getByRole('checkbox', { name: 'Reset protocol was used' });
      expect(reset).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(reset);
      expect(reset).not.toBeChecked();
      fireEvent.change(screen.getByLabelText('Contact level reached'), { target: { value: 'light_technical' } });
      expect(screen.getByLabelText('Contact level reached')).toHaveValue('');
      await wait(RESEND_MS);
      expect(sends).toBe(2);
      expect(note).not.toHaveAttribute('readonly');
      expect(note).toHaveValue('Good footwork');
      expect(reset).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByTestId('finish-fields-locked')).toBeNull();
    });
  });

  const lost = (): never => {
    throw new TypeError('Failed to fetch');
  };

  it('while a save waits, the console says beside its controls what is asked and not saved; the switch is described by it', async () => {
    jest.useFakeTimers();
    let sends = 0;
    await renderKept(liveRun(), {
      patch: () => {
        sends += 1;
        return sends === 1 ? lost() : jsonResponse({ run: liveRun({ show_on_wall: true }) });
      },
    });
    // The line's status region is there before anything is asked, empty, so its first words are announced.
    expect(document.getElementById('asked-not-saved-ssrun_1')).toBeEmptyDOMElement();
    await tap('Allow on a TV', 'switch');
    const line = screen.getByText(/^Not saved yet: Allow on a TV: on\. The buttons follow what you asked/);
    expect(line.id).not.toBe('');
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-describedby', line.id);
    await wait(RESEND_MS);
    expect(screen.queryByText(/^Not saved yet:/)).toBeNull();
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).not.toHaveAttribute('aria-describedby');
  });

  it('a refused save gives back only what it asked while another save still waits', async () => {
    jest.useFakeTimers();
    let refusePause: ((response: Response) => void) | undefined;
    await renderKept(liveRun(), {
      patch: (body) => (body.action === 'pause'
        ? new Promise<Response>((resolve) => {
          refusePause = resolve;
        })
        : lost()),
    });
    await tap('Pause session');
    await tap('Allow on a TV', 'switch');
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    await act(async () => {
      refusePause?.(jsonResponse({ error: 'SESSION_SCRIPT_RUN_ALREADY_PAUSED' }, false, 409));
      await jest.advanceTimersByTimeAsync(0);
    });
    // The TV switch still waits; the pause is back to what the server holds.
    expect(within(waitingLine() as HTMLElement).getByText('Allow on a TV: on')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/^Not saved yet: Allow on a TV: on\./)).toBeInTheDocument();
  });

  it('a refused finish frees the controls at once, even while another save still waits', async () => {
    jest.useFakeTimers();
    let refuseFinish: ((response: Response) => void) | undefined;
    await renderKept(liveRun(), {
      patch: () => new Promise<Response>((resolve) => {
        refuseFinish = resolve;
      }),
      logPost: lost,
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    // Another part of the page keeps a save behind the finish (a here tap, which the finish does not
    // lock; the console's own log is locked while a finish waits).
    await act(async () => {
      await keepSave({
        label: 'Mark an athlete here',
        send: () => {
          throw new TypeError('Failed to fetch');
        },
      });
    });
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeDisabled();
    await act(async () => {
      refuseFinish?.(jsonResponse({ error: 'SESSION_SCRIPT_RUN_NOT_IN_PROGRESS' }, false, 409));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(within(waitingLine() as HTMLElement).getByText('Mark an athlete here')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause session' })).not.toBeDisabled();
    expect(screen.queryByText(/^Ending this session is not saved yet/)).toBeNull();
    // The finish's own refusal is said on the console, which stays; not in the page's list.
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent !== '')).toBe(true);
  });

  it('signing out while a finish waits frees the controls and takes its words away', async () => {
    jest.useFakeTimers();
    await renderKept(liveRun(), { patch: lost });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeDisabled();
    await act(async () => {
      clearRoleSession();
    });
    expect(screen.getByRole('button', { name: 'Pause session' })).not.toBeDisabled();
    expect(screen.queryByText(/^Ending this session is not saved yet/)).toBeNull();
  });

  it('after a sign-out drops kept saves, the next kept save starts clean: nothing they asked, no count of them', async () => {
    jest.useFakeTimers();
    await renderKept(liveRun(), { patch: lost, logPost: lost });
    await tap('Pause session');
    await openLog();
    await logPair();
    await act(async () => {
      clearRoleSession();
    });
    await act(async () => {
      createPersistentRoleSession('coach');
    });
    await logPair();
    expect(within(waitingLine() as HTMLElement).getByText('Intervention log: Round-3 endurance block')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeInTheDocument();
    expect(screen.getByText('One intervention is not saved yet. This page keeps sending it while it stays open.')).toBeInTheDocument();
  });

  it('a refusal that comes after the console has gone is said in the page\'s list, its name once', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const fetchMock = mockFetch({
      session: signedIn,
      patch: () => {
        sends += 1;
        return sends === 1 ? lost() : jsonResponse({ error: 'SESSION_SCRIPT_RUN_ALREADY_PAUSED' }, false, 409);
      },
      runsGet: () => jsonResponse({}, false, 500),
    });
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <>
          <SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />
          <SaveQueueNotice />
        </>,
      );
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Pause session');
    await act(async () => {
      view?.rerender(<SaveQueueNotice />);
    });
    await wait(RESEND_MS);
    expect(patchCalls(fetchMock)).toHaveLength(2);
    // Not known, so never under "Not saved:" (condition 2).
    expect(within(screen.getByRole('alert')).getByText(UNKNOWN_WORDS)).toBeInTheDocument();
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
    expect(screen.getByText(`Pause session: ${unknownOffPage('Check the session on the class screen before doing it again.')}`)).toBeInTheDocument();
  });

  it('a log refused after the console has gone is said in the page\'s list, without the athlete', async () => {
    jest.useFakeTimers();
    let posts = 0;
    mockFetch({
      session: signedIn,
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      // The landed check finds no new log of the pair: refused, not landed.
      logGet: () => jsonResponse({ items: [] }),
    });
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <>
          <SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />
          <SaveQueueNotice />
        </>,
      );
      await jest.advanceTimersByTimeAsync(0);
    });
    await openLog();
    await logPair();
    await act(async () => {
      view?.rerender(<SaveQueueNotice />);
    });
    await wait(RESEND_MS);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/^Intervention log: Round-3 endurance block: /)).toBeInTheDocument();
    expect(alert).not.toHaveTextContent('Jordan');
  });

  it('a log refused because its key was another log\'s forgets that key: the next tap of the pair is a new log', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1
          ? jsonResponse({ error: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, false, 409)
          : jsonResponse({ item: { execution_id: 'exec-2', created_at: '2026-08-17T00:00:00.000Z' } });
      },
    });
    await openLog();
    await logPair();
    await logPair();
    const keys = logPostCalls(fetchMock).map((body) => body.request_key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('a log answered 429 is "not now", not "no": kept and sent again with the same key', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1
          ? jsonResponse({ error: 'RATE_LIMITED' }, false, 429)
          : jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
    });
    await openLog();
    await logPair();
    expect(screen.queryByRole('alert')).toBeNull();
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(2);
    expect(posted[1].request_key).toBe(posted[0].request_key);
    expect(screen.getByText('logged')).toBeInTheDocument();
  });

  it('a refused log RESEND the ledger could not be checked for says the outcome is not known, in the log panel', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => {
        return posts < 2 ? jsonResponse({ items: [] }) : jsonResponse({}, false, 500);
      },
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS);
    expect(screen.getByRole('alert').textContent).toContain('Intervention log: Round-3 endurance block: the server refused it when it was sent again and could not be checked');
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
  });
  // The page opened before it could confirm who is signed in: the account check answers after the tap,
  // when the test says so.
  function lateSession() {
    const asked: Array<() => void> = [];
    return {
      session: () => new Promise<Response>((resolve) => {
        asked.push(() => resolve(signedIn()));
      }),
      answer: async () => {
        expect(asked.length).toBeGreaterThan(0);
        await act(async () => {
          for (const answerNow of asked.splice(0)) answerNow();
          await jest.advanceTimersByTimeAsync(0);
        });
      },
    };
  }

  it('a tap made before the page has confirmed who is signed in still shows what it asked once kept', async () => {
    jest.useFakeTimers();
    const check = lateSession();
    await renderKept(liveRun(), { session: check.session, patch: lost });
    await tap('Pause session');
    await check.answer();
    expect(within(waitingLine() as HTMLElement).getByText('Pause session')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    expect(screen.getByText(/^Not saved yet: Pause session\./)).toBeInTheDocument();
  });

  it('a log made before the page has confirmed who is signed in is still said to wait, in the log panel, once kept', async () => {
    jest.useFakeTimers();
    const check = lateSession();
    await renderKept(liveRun(), { session: check.session, logPost: lost });
    await openLog();
    await logPair();
    await check.answer();
    expect(within(waitingLine() as HTMLElement).getByText('Intervention log: Round-3 endurance block')).toBeInTheDocument();
    expect(screen.getByText('One intervention is not saved yet. This page keeps sending it while it stays open.')).toBeInTheDocument();
  });

  it('a finish made before the page has confirmed who is signed in still locks the controls once kept', async () => {
    jest.useFakeTimers();
    const check = lateSession();
    await renderKept(liveRun(), { session: check.session, patch: lost });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await check.answer();
    expect(within(waitingLine() as HTMLElement).getByText('Record as completed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Record as abandoned' })).toBeDisabled();
    expect(screen.getByText('Ending this session is not saved yet. This page keeps sending it, and it cannot be taken back.')).toBeInTheDocument();
  });

  it('what each save asked goes with its own answer: pause, resume, pause, and the last pause still waits after the first two land', async () => {
    jest.useFakeTimers();
    let sends = 0;
    await renderKept(liveRun(), {
      patch: (body) => {
        sends += 1;
        if (sends === 1) return lost();
        // The last pause is held back.
        if (sends === 4) return new Promise<Response>(() => {});
        return jsonResponse({ run: liveRun(body.action === 'pause' ? { is_paused: true, paused_at: 'x' } : {}) });
      },
    });
    await tap('Pause session');
    await tap('Resume session');
    await tap('Pause session');
    await wait(RESEND_MS);
    expect(sends).toBe(4);
    // The server holds the resume; the pause after it is asked and not saved.
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume session' })).toBeInTheDocument();
    expect(screen.getByText(/^Not saved yet: Pause session\./)).toBeInTheDocument();
  });

  it('once a kept log lands, its line goes even while another save still waits', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
      patch: lost,
    });
    await openLog();
    await logPair();
    await tap('Pause session');
    expect(screen.getByText('One intervention is not saved yet. This page keeps sending it while it stays open.')).toBeInTheDocument();
    await wait(RESEND_MS);
    expect(screen.getByText('logged')).toBeInTheDocument();
    expect(within(waitingLine() as HTMLElement).getByText('Pause session')).toBeInTheDocument();
    expect(screen.queryByText(/intervention is not saved yet/)).toBeNull();
  });

  it('another account\'s tap of the same pair sends its own key: the next person\'s log is never the last person\'s', async () => {
    jest.useFakeTimers();
    let account = 'acct-a';
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => jsonResponse({ authenticated: true, account_id: account }),
      logPost: lost,
    });
    await openLog();
    await logPair();
    // Someone else signed in by a path that writes no device mark; the page checks again on focus.
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(waitingLine()).toBeNull();
    await logPair();
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(2);
    expect(posted[1].made_by_account_id).toBe('acct-b');
    expect(posted[1].request_key).not.toBe(posted[0].request_key);
  });

  it('a tap made while the page checks again who is signed in, answered as another account, is never sent as that account: it is said not to be logged, and their own tap sends its own key', async () => {
    jest.useFakeTimers();
    let account = 'acct-a';
    const held: Array<() => void> = [];
    let holdChecks = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => (holdChecks
        ? new Promise<Response>((resolve) => {
          held.push(() => resolve(jsonResponse({ authenticated: true, account_id: account })));
        })
        : jsonResponse({ authenticated: true, account_id: account })),
      logPost: lost,
    });
    await openLog();
    await logPair();
    // Someone else signs in by a path that writes no device mark; the focus re-check is still out
    // when they tap the same pair.
    account = 'acct-b';
    holdChecks = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await logPair();
    await act(async () => {
      for (const answerNow of held.splice(0)) answerNow();
      await jest.advanceTimersByTimeAsync(0);
    });
    // Only the first person's own tap has gone out.
    expect(logPostCalls(fetchMock).map((post) => post.made_by_account_id)).toEqual(['acct-a']);
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    holdChecks = false;
    await logPair();
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(2);
    expect(posted[1].made_by_account_id).toBe('acct-b');
    expect(posted[1].request_key).not.toBe(posted[0].request_key);
  });

  it('a slow check that ends with another account: the last one\'s picks, already tapped, are never sent, and the next one logs their own', async () => {
    jest.useFakeTimers();
    let account = 'acct-a';
    let answer: (() => void) | undefined;
    let hold = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        const asked = account;
        const said = () => jsonResponse({ authenticated: true, account_id: asked });
        return hold ? new Promise<Response>((resolve) => { answer = () => resolve(said()); }) : said();
      },
      athletes: () => jsonResponse({ items: account === 'acct-a' ? [{ athlete_id: 'ath-9', full_name: 'Only Theirs' }] : [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }),
      decisions: () => jsonResponse({ decisions: [{ decision_id: account === 'acct-a' ? 'd-a' : 'd-b', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' }] }),
    });
    const choose = async (athleteId: string, decisionId: string) => {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: athleteId } });
        await jest.advanceTimersByTimeAsync(0);
      });
      fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
      fireEvent.change(screen.getByLabelText('Decision behind this (optional)'), { target: { value: decisionId } });
      await tap('Log intervention');
    };
    await openLog();
    account = 'acct-b';
    hold = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await choose('ath-9', 'd-a');
    await wait(2_000);
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    hold = false;
    await act(async () => {
      answer!();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    expect(screen.queryByText('Only Theirs')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed.');
    await choose('ath-1', 'd-b');
    expect(logPostCalls(fetchMock)).toEqual([expect.objectContaining({ athlete_id: 'ath-1', decision_id: 'd-b', made_by_account_id: 'acct-b' })]);
  });

  // What says the sign-in may have changed: the role session written again, or a check with no answer.
  it.each<[string, () => void, boolean]>([
    ['a session notice', () => { createPersistentRoleSession('coach'); }, false],
    ['a check that fails', () => { window.dispatchEvent(new Event('focus')); }, true],
  ])('while the account is checked again after %s, the panel shows no name or row and takes no log; the same account finds it as it was', async (_what, signal, fails) => {
    jest.useFakeTimers();
    let held: Array<() => void> | null = null;
    let failing = false;
    let lists = 0;
    const named = () => jsonResponse({ authenticated: true, account_id: 'acct-a' });
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        if (failing) return jsonResponse({}, false, 500);
        return held ? new Promise<Response>((resolve) => { held!.push(() => resolve(named())); }) : named();
      },
      athletes: () => { lists += 1; return jsonResponse({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }); },
      runLogGet: () => runLog('Row Name'),
      logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' }, replayed: true }),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } });
    await logPair();
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    expect(screen.getByText(/was already logged for Jordan P\./)).toBeInTheDocument();
    // Half typed: the box says nothing of it yet, so only the box itself can hold it.
    fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'earlier' } });
    const box = screen.getByLabelText('Started at (gym time)');
    const reads = lists;
    if (fails) failing = true;
    else held = [];
    await act(async () => {
      signal();
      await jest.advanceTimersByTimeAsync(0);
    });
    for (const named of [...screen.getAllByText(/Jordan P\./), screen.getByText('Row Name'), screen.getByLabelText('Decision behind this (optional)')]) expect(named).not.toBeVisible();
    expect(screen.getByText(/This page is checking who is signed in/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeDisabled();
    failing = false;
    await act(async () => {
      for (const answerNow of held ?? []) answerNow();
      held = null;
      await jest.advanceTimersByTimeAsync(RESEND_MS);
    });
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('ath-1');
    expect((screen.getByLabelText('Protocol') as HTMLSelectElement).value).toBe('proto-1');
    expect(screen.getByText('Row Name')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeEnabled();
    expect(lists).toBe(reads);
    expect(screen.getByLabelText('Started at (gym time)')).toBe(box);
    expect(logPostCalls(fetchMock)).toHaveLength(1);
  });

  it('a console that opens while the sign-in is in doubt opens with the panel hidden', async () => {
    jest.useFakeTimers();
    let hold = false;
    const fetchMock = mockFetch({ session: () => (hold ? new Promise<Response>(() => {}) : jsonResponse({ authenticated: true, account_id: 'acct-a' })) });
    await act(async () => { await prepareSaveQueue(); });
    hold = true;
    createPersistentRoleSession('coach');
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await openLog();
    expect(screen.getByLabelText('Athlete')).not.toBeVisible();
    expect(logPostCalls(fetchMock)).toHaveLength(0);
  });

  it('a check made only because the page was returned to leaves the panel as it is', async () => {
    jest.useFakeTimers();
    let hold = false;
    await renderKept(liveRun(), {
      session: () => (hold ? new Promise<Response>(() => {}) : jsonResponse({ authenticated: true, account_id: 'acct-a' })),
    });
    await openLog();
    hold = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(saveQueueAccountConfirmed()).toBe(false);
    expect(screen.getByLabelText('Athlete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeEnabled();
  });

  // Today's way: the first ask of who is signed in has no answer in time, so the log is not kept.
  describe('a log that is not kept', () => {
    const row = (extra: Record<string, unknown>) => ({
      execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', version: 1,
      recorded_by_account_id: 'acct-a', started_by_account_id: 'acct-a', ...extra,
    });
    /** Taps a pair with the first ask still out, and stops with the read before the write out too. */
    async function tapWithBeforeRead(handlers: Handlers, answers: () => Promise<void> = async () => {}) {
      const asks: Array<(response: Response) => void> = [];
      let before: ((response: Response) => void) | undefined;
      let ask: () => Response | Promise<Response> = () => new Promise<Response>((resolve) => { asks.push(resolve); });
      const { fetchMock } = await renderKept(liveRun(), {
        ...handlers,
        session: () => ask(),
        logGet: () => (before ? handlers.logGet?.() ?? jsonResponse({ items: [] }) : new Promise<Response>((resolve) => { before = resolve; })),
      });
      await openLog();
      await answers();
      await logPair();
      await wait(KEEP_WAIT_MS);
      expect(before).toBeDefined();
      return {
        fetchMock,
        answerAs: async (account: string) => {
          ask = () => jsonResponse({ authenticated: true, account_id: account });
          await act(async () => {
            for (const answer of asks.splice(0)) answer(jsonResponse({ authenticated: true, account_id: account }));
            await jest.advanceTimersByTimeAsync(0);
          });
        },
        holdAsks: () => { ask = () => new Promise<Response>((resolve) => { asks.push(resolve); }); },
        read: async () => {
          await act(async () => {
            before!(jsonResponse({ items: [] }));
            await jest.advanceTimersByTimeAsync(0);
          });
        },
      };
    }

    it('once the page knows who sent it, it goes with their name, and their own record after a lost answer is called logged; the next tap has a key of its own', async () => {
      jest.useFakeTimers();
      let key: unknown;
      const page = await tapWithBeforeRead({
        logPost: (body) => { key ??= body.request_key; return lost(); },
        logGet: () => jsonResponse({ items: [row({ execution_id: 'exec-other', request_key: 'other-tab-key' }), row({ request_key: key })] }),
      });
      await page.answerAs('acct-a');
      await page.read();
      expect(logPostCalls(page.fetchMock)[0]).toMatchObject({ made_by_account_id: 'acct-a', request_key: key });
      expect(screen.getByRole('alert')).toHaveTextContent('the server shows the intervention was logged.');
      expect(screen.getAllByText('logged')).toHaveLength(1);
      await logPair();
      expect(logPostCalls(page.fetchMock)[1].request_key).not.toBe(key);
    });

    it.each<[string, Record<string, unknown>]>([
      ['another account started', { started_by_account_id: 'acct-b', recorded_by_account_id: 'acct-a', version: 2 }],
      ['the server does not say who started', { started_by_account_id: undefined, recorded_by_account_id: 'acct-a', version: 2 }],
    ])('a record under its key that %s is not proof it was saved', async (_what, extra) => {
      jest.useFakeTimers();
      let key: unknown;
      const page = await tapWithBeforeRead({
        logPost: (body) => { key = body.request_key; return lost(); },
        logGet: () => jsonResponse({ items: [row({ request_key: key, ...extra })] }),
      });
      await page.answerAs('acct-a');
      await page.read();
      expect(screen.getByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('found by its key without the setting this tap gave, it is not called logged as said', async () => {
      jest.useFakeTimers();
      let key: unknown;
      const page = await tapWithBeforeRead({
        logPost: (body) => { key = body.request_key; return lost(); },
        logGet: () => jsonResponse({ items: [row({ request_key: key, trained_task_context_key: null, actual_start: null, decision_id: null })] }),
      }, async () => { fireEvent.change(screen.getByLabelText('Setting trained in (optional)'), { target: { value: 'context:open_floor' } }); });
      await page.answerAs('acct-a');
      await page.read();
      expect(screen.getByRole('alert')).toHaveTextContent('was already logged for Jordan P. in this session');
    });

    it('a "Now" sent with no time, found by its key: said to be saved without a start', async () => {
      jest.useFakeTimers();
      let key: unknown;
      const page = await tapWithBeforeRead({
        logPost: (body) => { key = body.request_key; return lost(); },
        logGet: () => jsonResponse({ items: [row({ request_key: key, actual_start: null })] }),
      }, async () => { fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } }); });
      await page.answerAs('acct-a');
      jest.setSystemTime(Date.now() + 60_000);
      await page.read();
      expect(logPostCalls(page.fetchMock)[0].started_ms_ago).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('saved without a start time');
    });

    it('refused as made by another account, it says the sign-in changed', async () => {
      jest.useFakeTimers();
      const page = await tapWithBeforeRead({ logPost: () => jsonResponse({ error: 'x', code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' }, false, 409) });
      await page.answerAs('acct-a');
      await page.read();
      expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    });

    it.each<[string, (page: Awaited<ReturnType<typeof tapWithBeforeRead>>) => Promise<void>]>([
      ['the account changes', async (page) => {
        await page.answerAs('acct-a');
        await page.answerAs('acct-b');
        await act(async () => {
          window.dispatchEvent(new Event('focus'));
          await jest.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByLabelText('Athlete')).toBeInTheDocument();
      }],
      ['the sign-in may have changed and is being checked', async (page) => {
        await page.answerAs('acct-a');
        page.holdAsks();
        await act(async () => {
          createPersistentRoleSession('coach');
          await jest.advanceTimersByTimeAsync(0);
        });
      }],
      ['the sign-in may have changed before anyone was confirmed, and it is another account', async (page) => {
        createPersistentRoleSession('coach');
        await page.answerAs('acct-b');
        expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
      }],
      ['another tab signs someone in before anyone was confirmed', async () => {
        await act(async () => {
          writeGymTabletSignedOutAt(Date.now());
          window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_OUT_KEY }));
          await jest.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByLabelText('Athlete')).not.toBeVisible();
      }],
    ])('%s while the read before the write is out: nothing is sent, and the coach is told to check The Work', async (what, change) => {
      jest.useFakeTimers();
      const page = await tapWithBeforeRead({});
      await change(page);
      await page.read();
      expect(logPostCalls(page.fetchMock)).toHaveLength(0);
      // Closed while its words are hidden, and opened again: they are still to be read.
      if (what.includes('may have changed and')) {
        await tap('Done logging');
        await openLog();
      }
      if (what !== 'the account changes') await page.answerAs(what.includes('another') ? 'acct-b' : 'acct-a');
      expect(logPostCalls(page.fetchMock)).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });

    it('hidden when the account then changes, those words are still there for whoever is confirmed', async () => {
      jest.useFakeTimers();
      const page = await tapWithBeforeRead({});
      await page.answerAs('acct-a');
      page.holdAsks();
      await act(async () => {
        createPersistentRoleSession('coach');
        await jest.advanceTimersByTimeAsync(0);
      });
      await page.read();
      await page.answerAs('acct-b');
      expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
      expect(screen.getByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
    });

    it('a tap waiting to be kept when the sign-in changes before anyone was confirmed is not sent as the account that answers', async () => {
      jest.useFakeTimers();
      const asks: Array<(response: Response) => void> = [];
      const { fetchMock } = await renderKept(liveRun(), { session: () => new Promise<Response>((resolve) => { asks.push(resolve); }) });
      await openLog();
      await logPair();
      createPersistentRoleSession('coach');
      await wait(0);
      expect(asks).toHaveLength(2);
      await act(async () => {
        for (const answer of asks) answer(jsonResponse({ authenticated: true, account_id: 'acct-b' }));
        await jest.advanceTimersByTimeAsync(0);
      });
      await wait(0);
      expect(logPostCalls(fetchMock)).toHaveLength(0);
      expect(screen.getByLabelText('Athlete')).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    });

    it('two people on a page that never learns who is signed in: the first one\'s record, found after the second one\'s lost answer, is not called theirs', async () => {
      jest.useFakeTimers();
      let key: unknown;
      let posts = 0;
      let recovery: 'fails' | 'answers' = 'fails';
      const { fetchMock } = await renderKept(liveRun(), {
        session: () => jsonResponse({}, false, 500),
        // The first one's log is written, the second one's is answered with it; both answers are lost.
        logPost: (body) => { key ??= body.request_key; posts += 1; return lost(); },
        logGet: () => {
          if (posts === 0) return jsonResponse({ items: [] });
          return recovery === 'fails' ? jsonResponse({}, false, 500) : jsonResponse({ items: [row({ request_key: key })] });
        },
      });
      await openLog();
      await logPair();
      expect(screen.getByRole('alert')).toHaveTextContent('Check The Work before logging it again.');
      recovery = 'answers';
      await logPair();
      const sent = logPostCalls(fetchMock);
      expect(sent.map((post) => post.request_key)).toEqual([key, key]);
      expect(sent[1].made_by_account_id).toBeUndefined();
      expect(screen.getByRole('alert')).toHaveTextContent('No clear answer came back and the server could not be checked. Check The Work before logging it again.');
      expect(screen.queryByText('logged')).toBeNull();
    });
  });

  it('a pair key first sent on today\'s path that replays the last person\'s log is theirs: the next account\'s log is sent again under its own key, and written', async () => {
    jest.useFakeTimers();
    let checks = 0;
    let firstKey: unknown;
    const { fetchMock } = await renderKept(liveRun(), {
      // The page cannot tell who is signed in at first, so the first log goes today's way.
      session: () => {
        checks += 1;
        return checks <= 2 ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-b' });
      },
      logPost: (body) => {
        if (firstKey === undefined) {
          // Today's path: it reached the server and wrote the last person's log; the answer was lost.
          firstKey = body.request_key;
          return lost();
        }
        if (body.request_key === firstKey) {
          return jsonResponse({ item: { execution_id: 'exec-a', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-a', version: 1 }, replayed: true });
        }
        return jsonResponse({ item: { execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-b' } });
      },
    });
    await openLog();
    await logPair();
    expect(logPostCalls(fetchMock)[0].made_by_account_id).toBeUndefined();
    // Someone else, now known to the page, logs the same pair.
    await logPair();
    // The tap that tells the page who this is was picked on a panel it cannot tie to them: not sent.
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    expect(logPostCalls(fetchMock)).toHaveLength(1);
    await logPair();
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(3);
    expect(posted[1]).toEqual(expect.objectContaining({ request_key: firstKey, made_by_account_id: 'acct-b' }));
    expect(posted[2]).toEqual(expect.objectContaining({ made_by_account_id: 'acct-b' }));
    expect(posted[2].request_key).not.toBe(firstKey);
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  it('a pair key that holds another account\'s log with other answers: the next account\'s log is written under its own key, never called already logged', async () => {
    jest.useFakeTimers();
    let checks = 0;
    let firstKey: unknown;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        checks += 1;
        return checks <= 2 ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-b' });
      },
      logPost: (body) => {
        if (firstKey === undefined) {
          firstKey = body.request_key;
          return lost();
        }
        if (body.request_key === firstKey) return jsonResponse({ error: 'used', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, false, 409);
        return jsonResponse({ item: { execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-b' } });
      },
      logGet: () => jsonResponse({
        items: checks <= 2 ? [] : [{
          execution_id: 'exec-a', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1',
          recorded_by_account_id: 'acct-a', version: 1, request_key: firstKey,
        }],
      }),
    });
    await openLog();
    await logPair();
    await logPair();
    // The tap that tells the page who this is was picked on a panel it cannot tie to them: not sent.
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    expect(logPostCalls(fetchMock)).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Setting trained in (optional)'), { target: { value: 'context:open_floor' } });
    await logPair();
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(3);
    expect(posted[1].request_key).toBe(firstKey);
    expect(posted[2]).toMatchObject({ made_by_account_id: 'acct-b', trained_task_context_key: 'context:open_floor' });
    expect(posted[2].request_key).not.toBe(firstKey);
    expect(screen.queryByText(/was already logged/)).toBeNull();
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  // The other account's log was corrected before this one's was sent, here by the very person now signed
  // in: the record names them as its recorder, and only started_by_account_id says whose log it is.
  it.each([
    ['replayed', () => null],
    ['refused for its other answers', () => jsonResponse({ error: 'used', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, false, 409)],
  ])('a pair key that holds another account\'s log, corrected since, and %s: this account\'s log is still written, under its own key', async (_what, refusal) => {
    jest.useFakeTimers();
    let checks = 0;
    let firstKey: unknown;
    const corrected = () => ({
      execution_id: 'exec-a2', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1',
      version: 2, recorded_by_account_id: 'acct-b', started_by_account_id: 'acct-a', request_key: firstKey,
    });
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        checks += 1;
        return checks <= 2 ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-b' });
      },
      logPost: (body) => {
        if (firstKey === undefined) {
          firstKey = body.request_key;
          return lost();
        }
        if (body.request_key === firstKey) return refusal() ?? jsonResponse({ item: corrected(), replayed: true });
        return jsonResponse({ item: { execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-b', started_by_account_id: 'acct-b', version: 1 } });
      },
      logGet: () => jsonResponse({ items: checks <= 2 ? [] : [corrected()] }),
    });
    await openLog();
    await logPair();
    await logPair();
    // The tap that tells the page who this is was picked on a panel it cannot tie to them: not sent.
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
    expect(logPostCalls(fetchMock)).toHaveLength(1);
    await logPair();
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    expect(posted).toHaveLength(3);
    expect(posted[1].request_key).toBe(firstKey);
    expect(posted[2].made_by_account_id).toBe('acct-b');
    expect(posted[2].request_key).not.toBe(firstKey);
    expect(screen.queryByText(/was already logged/)).toBeNull();
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  it('another account signs in with the log panel filled in: nothing the first one loaded, picked or was told is left, and the lists are read again', async () => {
    jest.useFakeTimers();
    let account = 'acct-a';
    let holdDecisions = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => jsonResponse({ authenticated: true, account_id: account }),
      athletes: () => jsonResponse({
        items: account === 'acct-a'
          ? [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-9', full_name: 'Only Theirs' }]
          : [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }],
      }),
      decisions: () => (holdDecisions
        ? new Promise<Response>(() => {})
        : jsonResponse({ decisions: [{ decision_id: 'd-1', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' }] })),
      // Replayed, "Now" said: the panel's words name the athlete.
      logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z', actual_start: '2026-08-17T00:00:00.000Z' }, replayed: true }),
    });
    const lists = () => fetchMock.mock.calls.filter(([url]) => /athletes\/list|coach\/intervention-protocols/.test(String(url))).length;
    const choose = (label: string, value: string) => act(async () => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      await jest.advanceTimersByTimeAsync(0);
    });
    await openLog();
    await choose('Athlete', 'ath-1');
    await choose('Protocol', 'proto-1');
    await choose('When it started (optional)', 'now');
    await tap('Log intervention');
    await wait(0);
    expect(screen.getByText(/was already logged for Jordan P\./)).toBeInTheDocument();
    expect(screen.getByText('Aug 10, 2026, 12:00 PM')).toBeInTheDocument();
    expect(lists()).toBe(2);

    account = 'acct-b';
    holdDecisions = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(lists()).toBe(4);
    // Known to be someone else: the first one's outcome is not theirs to check.
    expect(screen.queryByText(/may not have been saved/)).toBeNull();
    expect(screen.queryByText(/was already logged/)).toBeNull();
    expect(screen.queryByText('logged')).toBeNull();
    expect(screen.queryByText('Aug 10, 2026, 12:00 PM')).toBeNull();
    expect(screen.queryByText('Only Theirs')).toBeNull();
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
    // The same athlete picked again: the first account's decisions are not offered while this one's load.
    await choose('Athlete', 'ath-1');
    expect(screen.getByText('Loading their decisions…')).toBeInTheDocument();
    expect(screen.queryByText('Aug 10, 2026, 12:00 PM')).toBeNull();
  });

  /** This run's logs as the server lists them. */
  const runLog = (name: string) => jsonResponse({
    items: [{ execution_id: `exec-${name}`, lineage_id: `exec-${name}`, session_run_id: 'ssrun_1', athlete_name: name, protocol_title: 'Round-3 endurance block', created_at: 'x' }],
  });

  it.each([
    ['the page is returned to', async () => { act(() => { window.dispatchEvent(new Event('focus')); }); }],
    ['the page is shown again', async () => { act(() => { document.dispatchEvent(new Event('visibilitychange')); }); }],
    ['it is back online', async () => { act(() => { window.dispatchEvent(new Event('online')); }); }],
    ['the panel is opened again', async () => {
      await tap('Done logging');
      await tap('Log an intervention...');
    }],
  ])('after a drop the panel stays empty and says why until the account is known, asks again when %s, and shows no late list of the last account\'s', async (_when, comeBack) => {
    jest.useFakeTimers();
    let account: string | null = 'acct-a';
    let lateList: ((response: Response) => void) | undefined;
    let listReads = 0;
    const listOf = (name: string) => jsonResponse({ items: [{ athlete_id: `ath-${name}`, full_name: name }] });
    await renderKept(liveRun(), {
      session: () => (account === null ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: account })),
      athletes: () => {
        listReads += 1;
        return listReads === 1 ? new Promise<Response>((resolve) => { lateList = resolve; }) : listOf('Theirs Now');
      },
      protocols: () => jsonResponse({ items: [{ protocol_id: 'p-x', title: 'Plan title', version: 1, athlete_id: null, status: 'active' }] }),
      runLogGet: () => runLog(account === 'acct-b' ? 'Second Row' : 'First Row'),
    });
    await openLog();
    expect(screen.getByText('First Row')).toBeInTheDocument();
    expect(screen.getByText('Plan title (v1)')).toBeInTheDocument();
    // Signed out, and the check of who is here now fails.
    account = null;
    await act(async () => {
      clearRoleSession();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText('First Row')).toBeNull();
    expect(screen.queryByText('Plan title (v1)')).toBeNull();
    expect(screen.getByText(/This page is checking who is signed in/)).toBeInTheDocument();
    await act(async () => {
      lateList!(listOf('First Only'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText('First Only')).toBeNull();
    account = 'acct-b';
    await comeBack();
    await wait(0);
    expect(screen.queryByText(/This page is checking who is signed in/)).toBeNull();
    expect(screen.getByText('Theirs Now')).toBeInTheDocument();
    expect(screen.getByText('Second Row')).toBeInTheDocument();
  });

  // The drop comes from a session check, not a sign-out on this page: React then draws later, and the held
  // answers, given in the same moment, come before it has cleaned up the reads that asked.
  it.each([['answers', true], ['fails', false]])('a read sent under the last account that %s right after the drop, before the screen has caught up, shows none of their names or rows', async (_what, ok) => {
    jest.useFakeTimers();
    let account: string | null = 'acct-a';
    const landers: Array<() => void> = [];
    const held = (response: () => Response) => new Promise<Response>((resolve) => { landers.push(() => resolve(ok ? response() : jsonResponse({}, false, 500))); });
    let logReads = 0;
    await renderKept(liveRun(), {
      session: () => jsonResponse(account === null ? { authenticated: false } : { authenticated: true, account_id: account }),
      athletes: () => held(() => jsonResponse({ items: [{ athlete_id: 'ath-a', full_name: 'First Only' }] })),
      protocols: () => held(() => jsonResponse({ items: [{ protocol_id: 'p-a', title: 'First Plan', version: 1, athlete_id: null, status: 'active' }] })),
      runLogGet: () => {
        logReads += 1;
        return logReads === 1 ? runLog('First Row') : held(() => runLog('Late Row'));
      },
    });
    await openLog();
    expect(screen.getByText('First Row')).toBeInTheDocument();
    // Returned to later: the logged rows are read again, and that read is still out.
    await wait(60_000);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(landers).toHaveLength(3);
    account = null;
    const before = saveQueueGeneration();
    const stop = subscribeSaveQueue(() => {
      if (saveQueueGeneration() !== before) for (const land of landers.splice(0)) land();
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    stop();
    for (const words of [/First Only/, /First Plan/, /First Row/, /Late Row/, /could not be loaded/]) expect(screen.queryByText(words)).toBeNull();
    expect(screen.queryByTestId('run-logs-unread')).toBeNull();
    expect(screen.getByText(/This page is checking who is signed in/)).toBeInTheDocument();
  });

  it('a panel used while the page could not tell who is signed in is emptied for the first account it does confirm', async () => {
    jest.useFakeTimers();
    let known = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => (known ? jsonResponse({ authenticated: true, account_id: 'acct-b' }) : jsonResponse({}, false, 500)),
      logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: 'x', actual_start: '2026-08-17T00:00:00.000Z' }, replayed: true }),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } });
    await logPair();
    expect(screen.getByText(/was already logged for Jordan P\./)).toBeInTheDocument();
    const lists = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('athletes/list')).length;
    expect(lists()).toBe(1);
    known = true;
    await act(async () => {
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/was already logged/)).toBeNull();
    // It may be the same coach, so that there was something to check is still said, naming nobody.
    expect(screen.getByRole('alert')).toHaveTextContent('may not have been saved. Check The Work before logging it again.');
    expect(screen.queryByText('logged')).toBeNull();
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
    expect(lists()).toBe(2);
  });

  it.each([[true], [false]])('emptied that way with a log still unanswered (%s), the line is there only for that log, and the late answer changes nothing', async (sent) => {
    jest.useFakeTimers();
    let known = false;
    let land: ((response: Response) => void) | undefined;
    await renderKept(liveRun(), {
      session: () => (known ? jsonResponse({ authenticated: true, account_id: 'acct-b' }) : jsonResponse({}, false, 500)),
      logPost: () => new Promise<Response>((resolve) => { land = resolve; }),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } });
    if (sent) await logPair();
    known = true;
    await act(async () => {
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/may not have been saved/) !== null).toBe(sent);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await act(async () => {
      land?.(jsonResponse({ item: { execution_id: 'exec-1', created_at: 'x', actual_start: '2026-08-17T00:00:00.000Z' }, replayed: true }));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/was already logged/)).toBeNull();
    expect(screen.queryByText('logged')).toBeNull();
    expect((screen.getByLabelText('Protocol') as HTMLSelectElement).value).toBe('proto-1');
  });

  it('words about a tap that was never sent do not become a log to check', async () => {
    jest.useFakeTimers();
    let known = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => (known ? jsonResponse({ authenticated: true, account_id: 'acct-a' }) : jsonResponse({}, false, 500)),
    });
    await openLog();
    await tap('Log intervention');
    expect(screen.getByRole('alert')).toHaveTextContent('Pick an athlete and a protocol first.');
    known = true;
    await act(async () => {
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    expect(screen.queryByText(/may not have been saved/)).toBeNull();
  });

  it('a tap refused because the sign-in went keeps saying it was not logged once the next account is confirmed', async () => {
    jest.useFakeTimers();
    let answer: () => Response = () => jsonResponse({}, false, 500);
    const { fetchMock } = await renderKept(liveRun(), { session: () => answer() });
    await openLog();
    answer = () => jsonResponse({ authenticated: false });
    await logPair();
    expect(screen.getByRole('alert')).toHaveTextContent('the sign-in on this page changed. Log it again.');
    answer = () => jsonResponse({ authenticated: true, account_id: 'acct-b' });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/This page is checking who is signed in/)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('the sign-in on this page changed. Log it again.');
    expect(logPostCalls(fetchMock)).toHaveLength(0);
  });

  it('a sign that the sign-in changed before the first check has answered: whoever is confirmed finds the panel empty', async () => {
    jest.useFakeTimers();
    const asks: Array<(response: Response) => void> = [];
    await renderKept(liveRun(), { session: () => new Promise<Response>((resolve) => { asks.push(resolve); }) });
    await openLog();
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await act(async () => {
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(asks.length).toBeGreaterThan(1);
    for (const answer of asks) {
      await act(async () => {
        answer(jsonResponse({ authenticated: true, account_id: 'acct-a' }));
        await jest.advanceTimersByTimeAsync(0);
      });
    }
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('');
  });

  it('a known account whose re-check fails once as the console opens is not an unnamed one: its lists are hidden, not emptied, until it is confirmed again', async () => {
    jest.useFakeTimers();
    let fails = false;
    mockFetch({ session: () => (fails ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-a' })) });
    await act(async () => {
      void prepareSaveQueue();
      await jest.advanceTimersByTimeAsync(0);
    });
    fails = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await openLog();
    expect(screen.getByLabelText('Athlete')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeDisabled();
    const lists = () => (global.fetch as jest.Mock).mock.calls.filter((call) => String(call[0]).includes('/api/pilot/athletes/list')).length;
    expect(lists()).toBe(1);
    fails = false;
    await wait(RESEND_MS);
    expect(saveQueueAccountConfirmed()).toBe(true);
    expect(screen.getByLabelText('Athlete')).toBeVisible();
    expect(lists()).toBe(1);
  });

  it('a tap still waiting to be kept when the account goes is not sent as the next person\'s: the panel says so, with no name', async () => {
    jest.useFakeTimers();
    let answer: ((response: Response) => void) | undefined;
    let hold = false;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => (hold ? new Promise<Response>((resolve) => { answer = resolve; }) : jsonResponse({ authenticated: true, account_id: 'acct-a' })),
      logPost: () => jsonResponse({ item: { execution_id: 'exec-1', created_at: 'x' } }),
    });
    await openLog();
    hold = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await logPair();
    await act(async () => {
      answer!(jsonResponse({ authenticated: false }));
      await jest.advanceTimersByTimeAsync(0);
    });
    await wait(0);
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    expect(screen.queryByText('logged')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The intervention was not logged: the sign-in on this page changed. Log it again.');
  });

  it('a log sent today\'s way whose answer comes after a drop puts no name on the next person\'s screen', async () => {
    jest.useFakeTimers();
    let checks = 0;
    let land: (response: Response) => void = () => {};
    await renderKept(liveRun(), {
      session: () => {
        checks += 1;
        return checks <= 2 ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-b' });
      },
      logPost: () => new Promise<Response>((resolve) => { land = resolve; }),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('When it started (optional)'), { target: { value: 'now' } });
    await logPair();
    await act(async () => {
      clearRoleSession();
      await jest.advanceTimersByTimeAsync(0);
    });
    // The next person is not kept waiting for that answer.
    createPersistentRoleSession('coach');
    await wait(0);
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeEnabled();
    await act(async () => {
      land(jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z', actual_start: '2026-08-17T00:00:00.000Z' }, replayed: true }));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText(/was already logged/)).toBeNull();
    expect(screen.queryByText('logged')).toBeNull();
  });

  it('a log sent again under its own key after replaying another account\'s log is found by that key, not the pair\'s', async () => {
    jest.useFakeTimers();
    let checks = 0;
    let firstKey: unknown;
    let ownKey: unknown;
    let ownSends = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        checks += 1;
        return checks <= 2 ? jsonResponse({}, false, 500) : jsonResponse({ authenticated: true, account_id: 'acct-b' });
      },
      logPost: (body) => {
        if (firstKey === undefined) {
          firstKey = body.request_key;
          return lost();
        }
        if (body.request_key === firstKey) {
          return jsonResponse({ item: { execution_id: 'exec-a', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-a', version: 1 }, replayed: true });
        }
        ownKey = body.request_key;
        ownSends += 1;
        // Its own key's first send lands, its answer lost; the next is refused before the server's key lookup.
        return ownSends === 1 ? lost() : jsonResponse({ error: 'This account cannot log for that athlete.' }, false, 403);
      },
      logGet: () => jsonResponse({
        items: ownSends < 2 ? [] : [
          { execution_id: 'exec-a', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', recorded_by_account_id: 'acct-a', version: 1, request_key: firstKey },
          { execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', recorded_by_account_id: 'acct-b', version: 1, request_key: ownKey },
        ],
      }),
    });
    await openLog();
    await logPair();
    await logPair();
    expect(logPostCalls(fetchMock)).toHaveLength(1);
    await logPair();
    await wait(RESEND_MS);
    await wait(RESEND_MS);
    expect(logPostCalls(fetchMock)).toHaveLength(4);
    expect(ownSends).toBe(2);
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  it('a ledger that names no request keys (an older server) leaves a refused RESEND not known, never taken as landed or not', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => jsonResponse({ items: posts < 2 ? [] : [{ execution_id: 'exec-x', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', recorded_by_account_id: 'acct-a', version: 1 }] }),
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS);
    expect(screen.getByRole('alert').textContent).toContain('Intervention log: Round-3 endurance block: the server refused it when it was sent again and could not be checked');
    expect(screen.queryByText('logged')).toBeNull();
  });

  it('a ledger that names keys, holding only keyless older logs, reads a refused RESEND as not logged (not as not known)', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'This protocol changed since it was loaded.', code: 'RECORD_CHANGED' }, false, 409);
      },
      logGet: () => jsonResponse({ items: [{ execution_id: 'exec-old', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1', recorded_by_account_id: 'acct-a', version: 1, request_key: null }] }),
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS);
    expect(screen.getByRole('alert')).toHaveTextContent('This protocol changed since it was loaded.');
    expect(screen.getByRole('alert').textContent).not.toContain('could not be checked');
    expect(screen.queryByText('logged')).toBeNull();
  });

  it('a kept log reads no ledger before it is sent: the before picture is only today\'s way', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {});
    await openLog();
    await logPair();
    expect(logPostCalls(fetchMock)).toHaveLength(1);
    expect(screen.getAllByText('logged')).toHaveLength(1);
    const ledgerReads = fetchMock.mock.calls.filter(
      (call) => String(call[0]).includes('/intervention-executions?athlete_id=') && (call[1] as RequestInit | undefined)?.method !== 'POST',
    );
    expect(ledgerReads).toHaveLength(0);
  });

  it('a replay of this log as corrected by someone else since is still this log: never written twice (F-135)', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        // Written; the answer is lost. A head coach corrects it on The Work before the resend.
        if (posts === 1) return lost();
        return jsonResponse({
          item: { execution_id: 'exec-1b', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-head', version: 2 },
          replayed: true,
        });
      },
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS * 3);
    expect(logPostCalls(fetchMock)).toHaveLength(2);
    expect(screen.getAllByText('logged')).toHaveLength(1);
    expect(waitingLine()).toBeNull();
  });

  it('a refused RESEND is not read as landed by another account\'s new log of the pair', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => {
        return jsonResponse({
          items: posts < 2 ? [] : [{
            execution_id: 'exec-x', created_at: '2026-08-17T00:00:00.000Z', session_run_id: 'ssrun_1', protocol_id: 'proto-1',
            recorded_by_account_id: 'acct-x', version: 1,
          }],
        });
      },
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS);
    expect(screen.queryByText('logged')).toBeNull();
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent !== '')).toBe(true);
  });

  it('the next account\'s two taps of a pair whose key is not theirs carry one key of their own: one log, never two (F-135)', async () => {
    jest.useFakeTimers();
    let account = 'acct-a';
    let bPosts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => jsonResponse({ authenticated: true, account_id: account }),
      logPost: (body) => {
        if (body.made_by_account_id === 'acct-a') return lost();
        bPosts += 1;
        if (bPosts === 1) return lost();
        return jsonResponse({ item: { execution_id: 'exec-b', created_at: '2026-08-17T00:00:00.000Z', recorded_by_account_id: 'acct-b' } });
      },
    });
    await openLog();
    await logPair();
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await logPair();
    await logPair();
    await wait(RESEND_MS);
    const posted = logPostCalls(fetchMock);
    const bKeys = posted.filter((body) => body.made_by_account_id === 'acct-b').map((body) => body.request_key);
    expect(bKeys.length).toBeGreaterThanOrEqual(3);
    expect(new Set(bKeys).size).toBe(1);
    expect(bKeys[0]).not.toBe(posted[0].request_key);
    expect(screen.getAllByText('logged')).toHaveLength(1);
  });

  it('the same coach keeps a pair\'s key across a drop: a log retried after a 401 is the same log, never a second', async () => {
    jest.useFakeTimers();
    let posts = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        // The first send may have landed; its answer was lost. The resend meets a lapsed session.
        if (posts === 1) return lost();
        if (posts === 2) return jsonResponse({ error: 'UNAUTHENTICATED' }, false, 401);
        return jsonResponse({ item: { execution_id: 'exec-1', created_at: '2026-08-17T00:00:00.000Z' } });
      },
    });
    await openLog();
    await logPair();
    await wait(RESEND_MS);
    // Dropped at the 401, words and all.
    expect(waitingLine()).toBeNull();
    await logPair();
    const keys = logPostCalls(fetchMock).map((body) => body.request_key);
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[0]);
  });

  // Codex P2 (review 6062374955 on #2178): a log made after a finish is kept would be sent after it and
  // land on a session that has ended, as the server takes a log on any run. It is locked, as the run
  // actions are, while the finish waits.
  it('a kept finish locks the intervention log while it waits: no log is kept or sent after it', async () => {
    jest.useFakeTimers();
    const { fetchMock } = await renderKept(liveRun(), {
      patch: () => lost(),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    expect(screen.getByRole('button', { name: 'Log intervention' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    expect(screen.getByText('Ending this session is not saved yet. This page keeps sending it, and it cannot be taken back.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log intervention' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log intervention' }));
      await jest.advanceTimersByTimeAsync(0);
    });
    await wait(RESEND_MS);
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    expect(within(waitingLine() as HTMLElement).queryByText(/^Intervention log/)).toBeNull();
  });

  // Round 20, reviewer B: the finish counts as in hand from the tap, not only once kept. While the page
  // re-checks who is signed in, the finish waits for that answer, and a log tapped meanwhile must not be
  // kept after it.
  it('a finish waiting on the page\'s re-check of who is signed in already locks the log, and the lock is described by the finish\'s line', async () => {
    jest.useFakeTimers();
    let asks = 0;
    let hold: ((response: Response) => void) | undefined;
    const { fetchMock } = await renderKept(liveRun(), {
      session: () => {
        asks += 1;
        if (asks === 1) return signedIn();
        return new Promise<Response>((resolve) => {
          hold = resolve;
        });
      },
      patch: () => lost(),
    });
    await openLog();
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    // The role session is written again: the page asks again who is signed in, and the answer waits.
    await act(async () => {
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    const logButton = screen.getByRole('button', { name: 'Log intervention' });
    expect(logButton).toBeDisabled();
    await act(async () => {
      fireEvent.click(logButton);
      await jest.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      hold?.(signedIn());
      await jest.advanceTimersByTimeAsync(0);
    });
    await wait(RESEND_MS);
    expect(readSaveQueue().waiting).toEqual(['Record as completed']);
    expect(logPostCalls(fetchMock)).toHaveLength(0);
    const line = screen.getByText('Ending this session is not saved yet. This page keeps sending it, and it cannot be taken back.');
    expect(screen.getByRole('button', { name: 'Log intervention' }).getAttribute('aria-describedby')).toBe(line.id);
  });

  it('a log refused while a kept finish waits behind it is said in the page\'s list: the console goes once the finish lands', async () => {
    jest.useFakeTimers();
    let posts = 0;
    let reads = 0;
    const { onSettled } = await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => {
        reads += 1;
        return jsonResponse({ items: [] });
      },
      patch: (body) => jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' } }),
    });
    await openLog();
    await logPair();
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(RESEND_MS);
    // The landed check read the ledger.
    expect(reads).toBeGreaterThan(0);
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText(FAILED_WORDS)).toBeInTheDocument();
    expect(alert.getByText(/^Intervention log: Round-3 endurance block: /)).toBeInTheDocument();
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('a run action refused while a kept finish waits behind it is said in the page\'s list, not on the console', async () => {
    jest.useFakeTimers();
    let moves = 0;
    await renderKept(liveRun(), {
      patch: (body) => {
        if (body.action === 'finish') return new Promise<Response>(() => {});
        moves += 1;
        // Refused after the key was looked up and found unrecorded: not landed.
        return moves === 1 ? lost() : jsonResponse({ error: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT' }, false, 422);
      },
    });
    await tap('Next block');
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(RESEND_MS);
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText(FAILED_WORDS)).toBeInTheDocument();
    expect(alert.getByText(/^Move to Conditioning finish: /)).toBeInTheDocument();
  });

  it('a run action whose resend is refused, not decided by its key, while a kept finish waits is listed apart, with where to check', async () => {
    jest.useFakeTimers();
    let shows = 0;
    await renderKept(liveRun(), {
      patch: (body) => {
        if (body.action === 'finish') return new Promise<Response>(() => {});
        shows += 1;
        return shows === 1 ? lost() : jsonResponse({ error: 'FORBIDDEN' }, false, 403);
      },
    });
    await tap('Allow on a TV', 'switch');
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(RESEND_MS);
    expect(screen.getByText(UNKNOWN_WORDS)).toBeInTheDocument();
    expect(screen.getByText(`Allow on a TV: on: ${unknownOffPage('Check the session on the class screen before doing it again.')}`)).toBeInTheDocument();
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
  });

  it('a log whose outcome is not known while a kept finish waits is listed apart in the page\'s list, with where to check', async () => {
    jest.useFakeTimers();
    let posts = 0;
    await renderKept(liveRun(), {
      logPost: () => {
        posts += 1;
        return posts === 1 ? lost() : jsonResponse({ error: 'INTERVENTION_EXECUTION_PROTOCOL_INACTIVE' }, false, 409);
      },
      logGet: () => {
        return posts < 2 ? jsonResponse({ items: [] }) : jsonResponse({}, false, 500);
      },
      patch: () => new Promise<Response>(() => {}),
    });
    await openLog();
    await logPair();
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await wait(RESEND_MS);
    expect(screen.getByText(UNKNOWN_WORDS)).toBeInTheDocument();
    expect(screen.getByText(`Intervention log: Round-3 endurance block: ${unknownOffPage('Check The Work before logging it again.')}`)).toBeInTheDocument();
    expect(screen.queryByText(FAILED_WORDS)).toBeNull();
  });

  it('a no-shows tap refused while a kept finish waits behind it is said in the page\'s list', async () => {
    jest.useFakeTimers();
    let marks = 0;
    const tied = liveRun({ class_id: 'class-youth' });
    await renderKept(tied, {
      patch: (body) => {
        if (body.action === 'finish') return jsonResponse({ run: { ...tied, run_state: body.run_state, ended_at: 'x' } });
        marks += 1;
        // Refused after the key lookup: known not landed (a name still listed would not prove that).
        return marks === 1 ? lost() : jsonResponse({ error: 'SESSION_CLASS_NOT_STARTED', message: 'Not yet.' }, false, 409);
      },
      runsGet: () => jsonResponse({ run: tied, class: { class_id: 'class-youth', title: 'Youth boxing', start_at: 's', end_at: 'e', status: 'open', no_shows: 2, no_show_ids: ['ath-1', 'ath-2'] } }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await wait(0);
    await tap('Mark all 2 Absent');
    await tap('Record as completed');
    await wait(RESEND_MS);
    expect(screen.getByText('Mark the no-shows Absent: Not yet.')).toBeInTheDocument();
  });

  it('a log refused as another\'s key forgets only its own key: a newer tap\'s key stays the pair\'s while that tap waits', async () => {
    jest.useFakeTimers();
    const answers: Array<(response: Response) => void> = [];
    const { fetchMock } = await renderKept(liveRun(), {
      logPost: () => new Promise<Response>((resolve) => {
        answers.push(resolve);
      }),
    });
    const reused = () => jsonResponse({ error: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED', code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, false, 409);
    const answer = async (index: number, response: Response) => {
      await act(async () => {
        answers[index](response);
        await jest.advanceTimersByTimeAsync(0);
      });
    };
    await openLog();
    await logPair(); // A: first key, sent
    await logPair(); // B: the same pair while A waits, so the same key, behind A
    await answer(0, reused()); // A refused: its key is forgotten; B is sent
    await logPair(); // C: a new key, behind B
    await answer(1, reused()); // B refused: its key is no longer the pair's, so C's stays
    await logPair(); // D: the same pair while C waits, so C's key
    await answer(2, jsonResponse({ item: { execution_id: 'exec-3', created_at: '2026-08-17T00:00:00.000Z' } }));
    const keys = logPostCalls(fetchMock).map((body) => body.request_key);
    expect(keys).toHaveLength(4);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).toBe(keys[2]);
  });

  // SP-14 (lane SP14): a kept finish carries the levels on every send, and the answer that lands
  // hands the page the levels with the names of the members marked here when it was sent.
  it('a kept finish carries the contact levels on every send, and hands the page what they answered, named', async () => {
    jest.useFakeTimers();
    let sends = 0;
    const answer = { state: 'saved', saved: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }], not_saved: [] };
    const { fetchMock, onSettled } = await renderKept(liveRun(), {
      presence: () => jsonResponse({
        present: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }, { athlete_id: 'ath-2', full_name: 'Ben Ortiz' }],
        gym: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }, { athlete_id: 'ath-2', full_name: 'Ben Ortiz' }],
      }),
      patch: (body) => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' }, contact_levels: answer, medical_restriction_notes: [] });
      },
    });
    await tap('End session...');
    fireEvent.change(screen.getByLabelText('Contact level: Ben Ortiz'), { target: { value: 'open_sparring' } });
    await tap('Record as completed');
    await wait(RESEND_MS);
    const finishes = patchCalls(fetchMock).filter((body) => body.action === 'finish');
    expect(finishes).toHaveLength(2);
    for (const body of finishes) expect(body.athlete_contact_levels).toEqual([{ athlete_id: 'ath-2', contact_level: 'open_sparring' }]);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toEqual(expect.objectContaining({
      run_state: 'completed',
      levels: { answer: { contact_levels: answer, medical_restriction_notes: [] }, names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' }, sent: ['ath-2'] },
    }));
  });

  // SP-14 (lane SP14, reviewer finding): a here tap still waiting is a row in the levels, as it is in the
  // athletes present box (#2182), and a level set on it goes with the finish.
  it('a here tap still waiting is a row in the contact levels, and its level goes with the finish', async () => {
    jest.useFakeTimers();
    const ada = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
    const ben = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };
    let present = [ada];
    let taps = 0;
    const { fetchMock } = await renderKept(liveRun(), {
      presence: () => jsonResponse({ present: present.map((athlete) => ({ ...athlete, marked_at: 'x' })), gym: [ada, ben] }),
      presenceTap: () => {
        taps += 1;
        if (taps === 1) throw new TypeError('Failed to fetch');
        present = [ada, ben];
        return jsonResponse({ outcome: 'marked' });
      },
      patch: (body) => jsonResponse({ run: { ...liveRun(), run_state: body.run_state, ended_at: 'x' } }),
    });
    await tap('End session...');
    expect(screen.queryByLabelText('Contact level: Ben Ortiz')).toBeNull();
    // Ben tapped here; the send is lost, so it waits: his row is in the levels as it is in the box.
    await tap('Mark here Ben Ortiz');
    expect(taps).toBe(1);
    fireEvent.change(screen.getByLabelText('Contact level: Ben Ortiz'), { target: { value: 'controlled_sparring' } });
    await tap('Record as completed');
    await wait(RESEND_MS);
    await wait(0);
    const finishes = patchCalls(fetchMock).filter((body) => body.action === 'finish');
    expect(finishes.length).toBeGreaterThan(0);
    for (const body of finishes) {
      expect(body.athletes_present).toBe(2);
      expect(body.athlete_contact_levels).toEqual([{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }]);
    }
  });
});

// SP-14 (lane SP14, plan PR #2410 section 6): the contact levels at End session go with the finish.
// The panel's own promises are in SessionContactLevels.test.tsx; here, what the console sends and
// what it hands the page.
describe('the contact levels at End session (lane SP14)', () => {
  const ADA = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
  const BEN = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };
  const CY = { athlete_id: 'ath-3', full_name: 'Cy Marsh' };
  const hang = () => new Promise<Response>(() => {});
  const MARKED = {
    present: [
      { athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-08-14T22:05:00.000Z' },
      { athlete_id: 'ath-2', full_name: 'Ben Ortiz', marked_at: '2026-08-14T22:06:00.000Z' },
    ],
    // The route names who is marked here from the gym's own list (runs/[runId]/athletes/route.ts:87-88).
    gym: [ADA, BEN, CY],
  };
  const settledRow = { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' };
  const dropped = () => Promise.reject(new TypeError('Failed to fetch'));
  const settledSummary = { run_id: 'ssrun_1', script_id: 'scr-friday', run_state: 'completed', delivered_by_me: true };

  async function openPanel() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'End session...' })); });
  }
  async function finish() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as completed' })); });
  }
  const level = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  async function tapHere(name: string) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  }
  const finishes = (fetchMock: jest.Mock) => patchCalls(fetchMock).filter((body) => body.action === 'finish');

  it('the finish carries the session\'s level and each athlete\'s, for the athletes marked here', async () => {
    const { fetchMock } = await renderLive(liveRun(), { presence: () => jsonResponse(MARKED), patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    level('Contact level reached', 'conditioned');
    level('Contact level: Ben Ortiz', 'open_sparring');
    await finish();
    expect(patchCalls(fetchMock)).toEqual([{
      action: 'finish',
      run_state: 'completed', blocks_done: REACHED,
      athletes_present: 2,
      contact_level_reached: 'conditioned',
      athlete_contact_levels: [
        { athlete_id: 'ath-1', contact_level: 'conditioned' },
        { athlete_id: 'ath-2', contact_level: 'open_sparring' },
      ],
      levels_shown: ['ath-1', 'ath-2'],
    }]);
  });

  it('with every level at "Not set" the finish body is today\'s plus who the list showed, and the page gets exactly the run', async () => {
    const { fetchMock, onSettled } = await renderLive(liveRun(), { presence: () => jsonResponse(MARKED), patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    expect((screen.getByLabelText('Contact level reached') as HTMLSelectElement).value).toBe('');
    await finish();
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 2, levels_shown: ['ath-1', 'ath-2'] }]);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toStrictEqual(settledRow);
  });

  it('the choices stay while the panel closes and opens again', async () => {
    const { fetchMock } = await renderLive(liveRun(), { presence: () => jsonResponse(MARKED), patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    level('Contact level: Ada Reyes', 'none');
    fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' }));
    await openPanel();
    expect((screen.getByLabelText('Contact level: Ada Reyes') as HTMLSelectElement).value).toBe('none');
    await finish();
    expect(patchCalls(fetchMock)[0].athlete_contact_levels).toEqual([{ athlete_id: 'ath-1', contact_level: 'none' }]);
  });

  it('who is marked here could not be read: the session\'s level goes, no athlete\'s does', async () => {
    const { fetchMock } = await renderLive(liveRun(), { presence: () => jsonResponse({}, false, 500), patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    level('Contact level reached', 'open_sparring');
    expect(screen.getByTestId('contact-levels-unread')).toBeInTheDocument();
    await finish();
    expect(patchCalls(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, contact_level_reached: 'open_sparring' }]);
  });

  it('the answer\'s levels, P22\'s notes and the P14 notes go to the page with the names of who was marked here', async () => {
    const levels = {
      state: 'saved',
      saved: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }],
      not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: 'Not saved: words.' }],
    };
    const notes = { notes: [], unchecked: [] };
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: () => jsonResponse({ run: settledRow, contact_levels: levels, medical_restriction_notes: [], app_notes: notes }),
    });
    await openPanel();
    level('Contact level reached', 'open_sparring');
    await finish();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toStrictEqual({
      ...settledRow,
      levels: {
        answer: { contact_levels: levels, medical_restriction_notes: [], app_notes: notes },
        names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' },
        sent: ['ath-1', 'ath-2'],
      },
    });
  });

  // Reviewer on e3a0183d: a sign-out (or another account, or a 401) while the finish is on its way
  // drops the kept saves and the page's lines at once; the answer that lands after it is the run's
  // settle only, with no member's name and no P22 words.
  it('a drop while the finish is on its way: the answer is handed over without the members\' names or notes', async () => {
    const answer: { land?: (response: Response) => void } = {};
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: () => new Promise<Response>((resolve) => { answer.land = resolve; }),
    });
    await openPanel();
    level('Contact level: Ada Reyes', 'open_sparring');
    await finish();
    expect(answer.land).toBeDefined();
    act(() => { resetSaveQueueForTests(); });
    await act(async () => {
      answer.land!(jsonResponse({
        run: settledRow,
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: 'Not saved: words.' }] },
        medical_restriction_notes: [],
      }));
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toStrictEqual(settledRow);
    expect(onSettled.mock.calls[0][1]).toBe(true);
  });

  // The control: a drop before the finish is sent (another coach signed in, say) leaves that finish
  // the names of who is marked here when it is sent.
  it('a drop before the finish is sent leaves its answer the names of who was marked here', async () => {
    act(() => { resetSaveQueueForTests(); });
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: () => jsonResponse({
        run: settledRow,
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: 'Not saved: words.' }] },
        medical_restriction_notes: [],
      }),
    });
    await openPanel();
    level('Contact level: Ada Reyes', 'open_sparring');
    await finish();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0].levels.names).toEqual({ 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' });
  });

  it('a drop while a lost finish answer is being found: the run is handed over as settled, with no members\' names', async () => {
    const finished: { land?: (response: Response) => void } = {};
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: dropped,
      runsGet: () => jsonResponse({ run: null }),
      finishedGet: () => new Promise<Response>((resolve) => { finished.land = resolve; }),
    });
    await openPanel();
    level('Contact level: Ada Reyes', 'open_sparring');
    await finish();
    expect(finished.land).toBeDefined();
    act(() => { resetSaveQueueForTests(); });
    await act(async () => { finished.land!(jsonResponse({ runs: [settledSummary] })); });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toStrictEqual(settledSummary);
  });

  it('a finish with levels whose answer was lost is handed over as settled, its levels as not checked, never none', async () => {
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: dropped,
      runsGet: () => jsonResponse({ run: null }),
      finishedGet: () => jsonResponse({ runs: [settledSummary] }),
    });
    await openPanel();
    level('Contact level: Ben Ortiz', 'controlled_sparring');
    await finish();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).toEqual(expect.objectContaining({
      run_id: 'ssrun_1',
      run_state: 'completed',
      levels: { answer: null, names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' }, sentSparring: true },
    }));
  });

  it('a lost answer after only the session\'s level: not checked, with no notes to have missed', async () => {
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: dropped,
      runsGet: () => jsonResponse({ run: null }),
      finishedGet: () => jsonResponse({ runs: [settledSummary] }),
    });
    await openPanel();
    level('Contact level reached', 'conditioned');
    level('Contact level: Ada Reyes', '');
    level('Contact level: Ben Ortiz', '');
    await finish();
    // Both rows set back to "Not set": only the session's level went.
    expect(finishes(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 2, contact_level_reached: 'conditioned', levels_shown: ['ath-1', 'ath-2'] }]);
    expect(onSettled.mock.calls[0][0]).toEqual(expect.objectContaining({
      levels: { answer: null, names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' }, sentSparring: false },
    }));
  });

  it('a lost answer for a finish that sent no levels hands over the run as before', async () => {
    const { onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: dropped,
      runsGet: () => jsonResponse({ run: null }),
      finishedGet: () => jsonResponse({ runs: [settledSummary] }),
    });
    await openPanel();
    await finish();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0]).not.toHaveProperty('levels');
  });
  // Reviewer findings (SP14-3, before it opened): the rows are who the screen's own list has marked
  // here now, never a list read once when the panel opened.
  // FLOOR-1 (27D-F3): someone marked on another device after this list was read.
  it('a finish refused for someone the list did not show: nothing settles, the list is read again and names them above the levels, and the next finish says who it showed', async () => {
    const CY_MARKED = { ...MARKED, present: [...MARKED.present, { athlete_id: 'ath-3', full_name: 'Cy Marsh', marked_at: '2026-08-14T22:09:00.000Z' }] };
    let reads = 0;
    let sends = 0;
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => {
        reads += 1;
        return jsonResponse(reads === 1 ? MARKED : CY_MARKED);
      },
      patch: () => {
        sends += 1;
        return sends === 1
          ? jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-3'] }, false, 409)
          : jsonResponse({ run: settledRow });
      },
    });
    await openPanel();
    expect(screen.queryByLabelText('Contact level: Cy Marsh')).toBeNull();
    await finish();
    expect(onSettled).not.toHaveBeenCalled();
    expect(finishes(fetchMock)[0].levels_shown).toEqual(['ath-1', 'ath-2']);
    expect(reads).toBe(2);
    expect(screen.getByTestId('levels-not-shown')).toHaveTextContent(
      'The session has not ended. Cy Marsh is marked here and this list had not shown them. Set their contact level below (or leave it Not set), then end the session again.',
    );
    // No code or status is shown, and nothing says the finish's outcome is unknown.
    expect(document.body.textContent).not.toMatch(/SESSION_RUN_PRESENT_NOT_SHOWN|409|not known/);
    level('Contact level: Cy Marsh', 'none');
    await finish();
    expect(finishes(fetchMock)[1]).toEqual(expect.objectContaining({
      athlete_contact_levels: [{ athlete_id: 'ath-3', contact_level: 'none' }],
      levels_shown: ['ath-1', 'ath-2', 'ath-3'],
    }));
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  // Reviewer A on FLOOR-1: a list that cannot be read after the refusal never lets the finish end unchecked.
  it('after the refusal, a list that cannot be read again still sends who it last showed, so the finish is refused again, not ended unchecked', async () => {
    let reads = 0;
    let sends = 0;
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => {
        reads += 1;
        return reads === 1 ? jsonResponse(MARKED) : jsonResponse({ error: 'boom' }, false, 500);
      },
      patch: () => {
        sends += 1;
        return jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-3'] }, false, 409);
      },
    });
    await openPanel();
    await finish();
    expect(screen.getByTestId('levels-not-shown')).toHaveTextContent('Who is marked here could not be read again');
    await finish();
    expect(sends).toBe(2);
    expect(finishes(fetchMock)[1].levels_shown).toEqual(['ath-1', 'ath-2']);
    expect(onSettled).not.toHaveBeenCalled();
    expect(screen.getByTestId('levels-not-shown')).toBeInTheDocument();
  });

  // Codex P2 on #2644: dismissing the refusal line does not drop the check.
  it('after the refusal, "Keep delivering" and a list still unreadable: the next finish still says who the list last showed and is refused again', async () => {
    let reads = 0;
    let sends = 0;
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => {
        reads += 1;
        return reads === 1 ? jsonResponse(MARKED) : jsonResponse({ error: 'boom' }, false, 500);
      },
      patch: () => {
        sends += 1;
        return jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-3'] }, false, 409);
      },
    });
    await openPanel();
    await finish();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' })); });
    await openPanel();
    expect(screen.queryByTestId('levels-not-shown')).toBeNull();
    await finish();
    expect(sends).toBe(2);
    expect(finishes(fetchMock)[1].levels_shown).toEqual(['ath-1', 'ath-2']);
    expect(onSettled).not.toHaveBeenCalled();
    expect(screen.getByTestId('levels-not-shown')).toBeInTheDocument();
  });

  it('an abandoned finish is checked the same way; closing the panel takes the refusal line with it', async () => {
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      patch: () => jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-3'] }, false, 409),
    });
    await openPanel();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record as abandoned' })); });
    expect(finishes(fetchMock)[0]).toEqual(expect.objectContaining({ run_state: 'abandoned', levels_shown: ['ath-1', 'ath-2'] }));
    expect(onSettled).not.toHaveBeenCalled();
    expect(screen.getByTestId('levels-not-shown')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep delivering' })); });
    await openPanel();
    expect(screen.queryByTestId('levels-not-shown')).toBeNull();
  });

  it('a member unmarked after the panel opened has no row and no level, with no read needed', async () => {
    let present = [ADA, BEN];
    let reads = 0;
    const { fetchMock } = await renderLive(liveRun(), {
      // The first read answers; every read after it never does.
      presence: () => { reads += 1; return reads === 1 ? jsonResponse({ present, gym: [ADA, BEN, CY] }) : hang(); },
      presenceTap: () => { present = [BEN]; return jsonResponse({ outcome: 'unmarked' }); },
      patch: () => jsonResponse({ run: settledRow }),
    });
    await openPanel();
    level('Contact level reached', 'open_sparring');
    expect(screen.getByLabelText('Contact level: Ada Reyes')).toBeInTheDocument();
    await tapHere('Here Ada Reyes');
    expect(screen.getByRole('button', { name: 'Mark here Ada Reyes' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Contact level: Ada Reyes')).toBeNull();
    await finish();
    expect(finishes(fetchMock)).toEqual([{
      action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 1,
      contact_level_reached: 'open_sparring',
      athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }], levels_shown: ['ath-2'],
    }]);
  });

  it('a member marked after the panel opened gets a row at the session\'s level, and it goes with the finish, named', async () => {
    let present = [ADA];
    let reads = 0;
    const levels = { state: 'saved', saved: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }], not_saved: [] };
    const { fetchMock, onSettled } = await renderLive(liveRun(), {
      presence: () => { reads += 1; return reads === 1 ? jsonResponse({ present, gym: [ADA, BEN, CY] }) : hang(); },
      presenceTap: () => { present = [ADA, BEN]; return jsonResponse({ outcome: 'marked' }); },
      patch: () => jsonResponse({ run: settledRow, contact_levels: levels, medical_restriction_notes: [] }),
    });
    await openPanel();
    level('Contact level reached', 'open_sparring');
    await tapHere('Mark here Ben Ortiz');
    expect((screen.getByLabelText('Contact level: Ben Ortiz') as HTMLSelectElement).value).toBe('open_sparring');
    await finish();
    expect(finishes(fetchMock)[0].athlete_contact_levels).toEqual([
      { athlete_id: 'ath-1', contact_level: 'open_sparring' },
      { athlete_id: 'ath-2', contact_level: 'open_sparring' },
    ]);
    expect(onSettled.mock.calls[0][0].levels.names).toEqual({ 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' });
  });

  it('when the list is read again and who is marked has changed, the rows are the new list\'s', async () => {
    let present = [ADA];
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => jsonResponse({ present, gym: [ADA, BEN, CY] }),
      // A tap whose answer proves nothing: the list is read again, and another tablet swapped Ada for Ben.
      presenceTap: () => { present = [BEN]; return jsonResponse({ error: 'boom' }, false, 500); },
      patch: () => jsonResponse({ run: settledRow }),
    });
    await openPanel();
    level('Contact level reached', 'controlled_sparring');
    await tapHere('Mark here Cy Marsh');
    expect(screen.getByRole('button', { name: 'Here Ben Ortiz' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Contact level: Ada Reyes')).toBeNull();
    expect(screen.getByLabelText('Contact level: Ben Ortiz')).toBeInTheDocument();
    await finish();
    expect(finishes(fetchMock)[0].athlete_contact_levels).toEqual([{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }]);
  });

  it('a run the console takes over with the panel open starts at "Not set", with its own list: nothing of the last run\'s goes with its finish', async () => {
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      presenceTap: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
      runsGet: () => jsonResponse({ run: liveRun({ run_id: 'ssrun_2' }) }),
      patch: () => jsonResponse({ run: { ...settledRow, run_id: 'ssrun_2' } }),
    });
    // ssrun_2's own list: Cy alone is marked there.
    const answered = global.fetch as jest.Mock;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (
      String(input).includes('/runs/ssrun_2/athletes') && (init?.method ?? 'GET') === 'GET'
        ? Promise.resolve(jsonResponse({ present: [{ ...CY, marked_at: 'x' }], gym: [ADA, BEN, CY] }))
        : answered(input, init)
    )) as unknown as typeof fetch;
    await openPanel();
    level('Contact level reached', 'conditioned');
    level('Contact level: Ben Ortiz', 'open_sparring');
    // Refused as no longer live: the console asks what is live and takes over ssrun_2 in place.
    await tapHere('Here Ada Reyes');
    expect(await screen.findByLabelText('Contact level: Cy Marsh')).toBeInTheDocument();
    expect((screen.getByLabelText('Contact level reached') as HTMLSelectElement).value).toBe('');
    expect(screen.queryByLabelText('Contact level: Ada Reyes')).toBeNull();
    expect(screen.queryByLabelText('Contact level: Ben Ortiz')).toBeNull();
    level('Contact level: Cy Marsh', 'light_technical');
    await finish();
    const sent = fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/session-scripts/runs/ssrun_') && !String(url).endsWith('/athletes') && (init as RequestInit | undefined)?.method === 'PATCH');
    expect(sent).toHaveLength(1);
    expect(String(sent[0][0])).toMatch(/\/ssrun_2$/);
    expect(finishes(fetchMock)).toEqual([{
      action: 'finish', run_state: 'completed', blocks_done: REACHED, athletes_present: 1,
      athlete_contact_levels: [{ athlete_id: 'ath-3', contact_level: 'light_technical' }], levels_shown: ['ath-3'],
    }]);
  });

  it('a run taken over whose list has not come back yet is "reading": no member\'s level can go', async () => {
    await renderLive(liveRun(), {
      presence: () => jsonResponse(MARKED),
      presenceTap: () => jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409),
      runsGet: () => jsonResponse({ run: liveRun({ run_id: 'ssrun_2' }) }),
      patch: () => jsonResponse({ run: { ...settledRow, run_id: 'ssrun_2' } }),
    });
    // ssrun_2's list never answers.
    const answered = global.fetch as jest.Mock;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (
      String(input).includes('/runs/ssrun_2/athletes') ? hang() : answered(input, init)
    )) as unknown as typeof fetch;
    await openPanel();
    level('Contact level: Ben Ortiz', 'open_sparring');
    const lastRunsChoices = mockLevelsPanelDraws.at(-1)?.onChoices;
    mockLevelsPanelDraws.length = 0;
    await tapHere('Here Ada Reyes');
    expect(await screen.findByText('Reading who is marked here...')).toBeInTheDocument();
    expect(screen.queryByLabelText('Contact level: Ben Ortiz')).toBeNull();
    // Every draw for the run taken over (its own onChoices) was "reading": not one render, before its
    // list could report, held the last run's members (a tap in that render would have sent them).
    const taken = mockLevelsPanelDraws.filter((draw) => draw.onChoices !== lastRunsChoices);
    expect(taken.length).toBeGreaterThan(0);
    expect(taken.map((draw) => draw.marked)).toEqual(taken.map(() => 'reading'));
    level('Contact level reached', 'open_sparring');
    await finish();
    const sent = patchCalls(answered).filter((body) => body.action === 'finish');
    expect(sent).toHaveLength(1);
    expect(sent[0].contact_level_reached).toBe('open_sparring');
    expect(sent[0]).not.toHaveProperty('athlete_contact_levels');
  });

  it('a row set, then the list could not be read again: that row does not go, the session\'s level does', async () => {
    let reads = 0;
    const { fetchMock } = await renderLive(liveRun(), {
      presence: () => { reads += 1; return reads === 1 ? jsonResponse(MARKED) : jsonResponse({}, false, 500); },
      // A tap whose answer proves nothing: the list is read again, and that read fails.
      presenceTap: () => jsonResponse({ error: 'boom' }, false, 500),
      patch: () => jsonResponse({ run: settledRow }),
    });
    await openPanel();
    level('Contact level reached', 'conditioned');
    level('Contact level: Ben Ortiz', 'open_sparring');
    await tapHere('Mark here Cy Marsh');
    expect(screen.getByTestId('contact-levels-unread')).toBeInTheDocument();
    await finish();
    expect(finishes(fetchMock)).toHaveLength(1);
    expect(finishes(fetchMock)[0].contact_level_reached).toBe('conditioned');
    expect(finishes(fetchMock)[0]).not.toHaveProperty('athlete_contact_levels');
  });

  it('a finish tapped before the list is read sends the session\'s level only', async () => {
    const { fetchMock } = await renderLive(liveRun(), { presence: hang, patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    expect(screen.getByText('Reading who is marked here...')).toBeInTheDocument();
    level('Contact level reached', 'conditioned');
    await finish();
    expect(finishes(fetchMock)).toEqual([{ action: 'finish', run_state: 'completed', blocks_done: REACHED, contact_level_reached: 'conditioned' }]);
  });

  it('levels sent whose answer carries none are handed over as not checked, never as nothing', async () => {
    const { onSettled } = await renderLive(liveRun(), { presence: () => jsonResponse(MARKED), patch: () => jsonResponse({ run: settledRow }) });
    await openPanel();
    level('Contact level: Ben Ortiz', 'open_sparring');
    await finish();
    expect(onSettled.mock.calls[0][0]).toStrictEqual({
      ...settledRow,
      levels: { answer: null, names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' }, sentSparring: true },
    });
  });
});

// LIVESESS-1 PR a (App Overwatch's ruling in the wave 2 brief; OVERWATCH GO on #2705): End session
// refused because someone marked here was not on the levels list saves nothing. The coach's notes come
// back to the End session form and stay on this page until a finish is saved or the coach clears
// them, for the account that typed them only. A field typed in since keeps its new text.
describe('refused finish keeps the notes', () => {
  const NOT_SHOWN = () => jsonResponse({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['ath-1'] }, false, 409);
  const OLD = { deviation: 'Cut round three short', worked: 'Slip drill landed', didNot: 'Pace on the bags' };
  let account = 'acct-a';
  const session = () => jsonResponse({ authenticated: true, account_id: account });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    account = 'acct-a';
    createPersistentRoleSession('coach');
    resetSaveQueueForTests();
    resetFinishNotesForTests();
    jest.useFakeTimers();
  });

  afterEach(() => {
    // The console goes first: mounted, it asks who is signed in after a drop, and that answer would outlive the reset.
    cleanup();
    act(() => {
      resetSaveQueueForTests();
      resetFinishNotesForTests();
    });
  });

  async function wait(ms: number) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }

  async function click(name: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
      await jest.advanceTimersByTimeAsync(0);
    });
  }

  function type(label: string, value: string) {
    act(() => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    });
  }

  function typeAll() {
    type('Deviation from the plan', OLD.deviation);
    type('What worked', OLD.worked);
    type('What did not', OLD.didNot);
  }

  function fields() {
    return ['Deviation from the plan', 'What worked', 'What did not'].map((label) => (screen.getByLabelText(label) as HTMLTextAreaElement).value);
  }

  async function mountConsole(run = liveRun(), strict = false) {
    let view: ReturnType<typeof render> | undefined;
    const element = <SessionScriptLiveDelivery initialRun={run} onSettled={jest.fn()} onRunGone={jest.fn()} />;
    await act(async () => {
      view = render(strict ? <StrictMode>{element}</StrictMode> : element);
      await jest.advanceTimersByTimeAsync(0);
    });
    return view!;
  }

  async function mountNotice() {
    await act(async () => {
      render(<SaveQueueNotice />);
    });
  }

  function finishBodies(fetchMock: jest.Mock) {
    return patchCalls(fetchMock).filter((body) => body.action === 'finish');
  }

  // Offline when End session is tapped, then the coach leaves the class screen; the kept finish is
  // refused once it gets through.
  async function refusedOffPage() {
    let sends = 0;
    const fetchMock = mockFetch({
      session,
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return NOT_SHOWN();
      },
    });
    await mountNotice();
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    act(() => { first.unmount(); });
    await wait(RESEND_MS);
    return fetchMock;
  }

  it('refused off the page: the class screen opened again has the three notes back in the open End session form', async () => {
    const fetchMock = await refusedOffPage();
    expect(finishBodies(fetchMock)).toHaveLength(2);
    expect(document.body.textContent).toContain(NOTES_KEPT_OFF_PAGE);
    await mountConsole();
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    expect(screen.getByRole('button', { name: 'Record as completed' })).toBeEnabled();
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
  });

  it('refused on the page, then the coach leaves and comes back: the notes are back', async () => {
    mockFetch({ session, patch: NOT_SHOWN });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    act(() => { first.unmount(); });
    await mountConsole();
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
  });

  it('new text typed since is never overwritten: the older text is shown below, said, and can be cleared; the finish sends the new text only', async () => {
    let sends = 0;
    let refuse = true;
    const fetchMock = mockFetch({
      session,
      patch: () => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        return refuse ? NOT_SHOWN() : jsonResponse({ run: { ...liveRun(), run_state: 'completed', ended_at: 'x' } });
      },
    });
    await mountNotice();
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    act(() => { first.unmount(); });
    // Back on the class screen before the kept finish is answered: the coach types a new deviation.
    await mountConsole();
    await click('End session...');
    type('Deviation from the plan', 'Ran it as planned after all');
    await wait(RESEND_MS);
    expect(fields()).toEqual(['Ran it as planned after all', OLD.worked, OLD.didNot]);
    const older = screen.getByTestId('older-finish-notes');
    expect(older).toHaveTextContent(OLDER_NOTES_WORDS);
    expect(older).toHaveTextContent(`Deviation from the plan${OLD.deviation}`);
    expect(older).not.toHaveTextContent(OLD.worked);
    refuse = false;
    await click('Record as completed');
    const last = finishBodies(fetchMock).at(-1)!;
    expect(last).toEqual(expect.objectContaining({ deviation_note: 'Ran it as planned after all', what_worked: OLD.worked, what_did_not: OLD.didNot }));
    expect(JSON.stringify(last)).not.toContain(OLD.deviation);
  });

  it('"Clear older notes" takes the older text away, and it does not come back after leaving', async () => {
    let sends = 0;
    mockFetch({ session, patch: () => { sends += 1; if (sends === 1) throw new TypeError('Failed to fetch'); return NOT_SHOWN(); } });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    act(() => { first.unmount(); });
    const second = await mountConsole();
    await click('End session...');
    type('What worked', 'Footwork');
    await wait(RESEND_MS);
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(OLD.worked);
    await click('Clear older notes');
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    act(() => { second.unmount(); });
    await mountConsole();
    expect(fields()).toEqual([OLD.deviation, 'Footwork', OLD.didNot]);
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
  });

  it('another account signed in before the return: the form is empty, no note is anywhere on the page, and their End session sends none', async () => {
    const fetchMock = await refusedOffPage();
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await mountConsole();
    await click('End session...');
    expect(fields()).toEqual(['', '', '']);
    for (const text of Object.values(OLD)) expect(document.body.textContent).not.toContain(text);
    mockFetch({ session, patch: () => jsonResponse({ run: { ...liveRun(), run_state: 'completed', ended_at: 'x' } }) });
    await click('Record as completed');
    const sent = [...finishBodies(fetchMock), ...finishBodies(global.fetch as unknown as jest.Mock)].at(-1)!;
    expect(sent).not.toHaveProperty('deviation_note');
    expect(sent).not.toHaveProperty('what_worked');
    expect(sent).not.toHaveProperty('what_did_not');
  });

  it('another account signed in while the notes are back in the form: they go from the form, older text too', async () => {
    let sends = 0;
    mockFetch({ session, patch: () => { sends += 1; if (sends === 1) throw new TypeError('Failed to fetch'); return NOT_SHOWN(); } });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    act(() => { first.unmount(); });
    await mountConsole();
    await click('End session...');
    type('What did not', 'Nothing');
    await wait(RESEND_MS);
    expect(fields()).toEqual([OLD.deviation, OLD.worked, 'Nothing']);
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    for (const text of Object.values(OLD)) expect(document.body.textContent).not.toContain(text);
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
  });

  it('while the page checks again who is signed in, the notes are not shown; confirmed as the same account, they come back', async () => {
    await refusedOffPage();
    const held: Array<() => void> = [];
    mockFetch({
      session: () => new Promise<Response>((resolve) => { held.push(() => resolve(jsonResponse({ authenticated: true, account_id: 'acct-a' }))); }),
      patch: NOT_SHOWN,
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await mountConsole();
    expect(screen.queryByLabelText('Deviation from the plan')).toBeNull();
    for (const text of Object.values(OLD)) expect(document.body.textContent).not.toContain(text);
    await act(async () => {
      for (const answer of held.splice(0)) answer();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
  });

  it('the coach clears the three notes and leaves: nothing comes back', async () => {
    mockFetch({ session, patch: NOT_SHOWN });
    const kept = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    // Kept, as the control: leaving and coming back has them.
    act(() => { kept.unmount(); });
    const first = await mountConsole();
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    type('Deviation from the plan', '');
    type('What worked', '');
    type('What did not', '');
    act(() => { first.unmount(); });
    await mountConsole();
    expect(screen.queryByLabelText('Deviation from the plan')).toBeNull();
  });

  it('a finish of the run saved after the refusal: nothing is kept', async () => {
    let sends = 0;
    mockFetch({ session, patch: () => { sends += 1; return sends === 1 ? NOT_SHOWN() : jsonResponse({ run: { ...liveRun(), run_state: 'completed', ended_at: 'x' } }); } });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    await click('Record as completed');
    expect(sends).toBe(2);
    act(() => { first.unmount(); });
    await mountConsole();
    expect(screen.queryByLabelText('Deviation from the plan')).toBeNull();
  });

  // Reviewer A, finding 1: the most common case, refused while the console is still open.
  it('refused on the page, then another account signs in: the form empties and their End session sends none of the notes', async () => {
    let refuse = true;
    const fetchMock = mockFetch({ session, patch: () => (refuse ? NOT_SHOWN() : jsonResponse({ run: { ...liveRun(), run_state: 'completed', ended_at: 'x' } })) });
    await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(fields()).toEqual(['', '', '']);
    for (const text of Object.values(OLD)) expect(document.body.textContent).not.toContain(text);
    refuse = false;
    await click('Record as completed');
    const sent = finishBodies(fetchMock).at(-1)!;
    expect(sent).not.toHaveProperty('deviation_note');
    expect(sent).not.toHaveProperty('what_worked');
    expect(sent).not.toHaveProperty('what_did_not');
  });

  // Reviewer A, finding 2: strict mode runs each effect's cleanup once before the form re-renders.
  it('in strict mode the notes come back, and leaving again keeps them', async () => {
    await refusedOffPage();
    const second = await mountConsole(liveRun(), true);
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    act(() => { second.unmount(); });
    await mountConsole(liveRun(), true);
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
  });

  // Reviewer B, finding 1: the older text is not shown while the page checks again who is signed in.
  it('the older text is hidden while the account is checked again, and shown again once it is confirmed', async () => {
    let sends = 0;
    let hold = false;
    const held: Array<() => void> = [];
    mockFetch({
      session: () => (hold
        ? new Promise<Response>((resolve) => { held.push(() => resolve(jsonResponse({ authenticated: true, account_id: 'acct-a' }))); })
        : jsonResponse({ authenticated: true, account_id: 'acct-a' })),
      patch: () => { sends += 1; if (sends === 1) throw new TypeError('Failed to fetch'); return NOT_SHOWN(); },
    });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    act(() => { first.unmount(); });
    await mountConsole();
    await click('End session...');
    type('What worked', 'Footwork');
    await wait(RESEND_MS);
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(OLD.worked);
    hold = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    await act(async () => {
      for (const answer of held.splice(0)) answer();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(OLD.worked);
  });

  it('another run\'s console never shows them', async () => {
    await refusedOffPage();
    await mountConsole(liveRun({ run_id: 'ssrun_2' }));
    expect(screen.queryByLabelText('Deviation from the plan')).toBeNull();
    for (const text of Object.values(OLD)) expect(document.body.textContent).not.toContain(text);
  });

  it('a finish sent while nobody is confirmed signed in keeps nothing after its refusal', async () => {
    // No session check answers: the queue keeps nothing and the finish is sent once, as before.
    mockFetch({ patch: NOT_SHOWN });
    const first = await mountConsole();
    await click('End session...');
    typeAll();
    await click('Record as completed');
    expect(fields()).toEqual([OLD.deviation, OLD.worked, OLD.didNot]);
    act(() => { first.unmount(); });
    mockFetch({ session, patch: NOT_SHOWN });
    await mountConsole();
    await wait(0);
    expect(screen.queryByLabelText('Deviation from the plan')).toBeNull();
  });
});

// CLASSRUN-1 (R2 A-F1, A-F2): the console takes another live run over in place (a save or a read finds
// this run no longer live, and another is). The page keys the console on the run it mounted, so the
// console itself must follow the adopted run: its own plan and blocks, a fresh finish form (App
// Overwatch's ruling in the wave 3 brief), and typed notes shown as the earlier session's, not sent.
describe('a run taken over in place (CLASSRUN-1)', () => {
  const OTHER_PLAN = () => scriptDetail({
    script_id: 'scr-other',
    name: 'Saturday pads',
    blocks: [block('ob-1', 1, 'Pad rounds'), block('ob-2', 2, 'Cool down walk')],
  });
  const TYPED = { deviation: 'Swapped the bag rounds', worked: 'Partner slips', didNot: 'Warm-up ran long' };
  let account = 'acct-a';
  // CLASSLINE-1: a session check can be held, so the page stays checking who is signed in.
  let holdSession = false;
  const heldSessions: Array<() => void> = [];
  const session = () => (holdSession
    ? new Promise<Response>((resolve) => { heldSessions.push(() => resolve(jsonResponse({ authenticated: true, account_id: account }))); })
    : jsonResponse({ authenticated: true, account_id: account }));

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    account = 'acct-a';
    holdSession = false;
    heldSessions.length = 0;
    createPersistentRoleSession('coach');
    resetSaveQueueForTests();
    resetFinishNotesForTests();
    jest.useFakeTimers();
  });

  afterEach(() => {
    // The console goes first: mounted, it asks who is signed in after a drop, and that answer would outlive the reset.
    cleanup();
    act(() => {
      resetSaveQueueForTests();
      resetFinishNotesForTests();
    });
  });

  async function wait(ms: number) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }

  async function click(name: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
      await jest.advanceTimersByTimeAsync(0);
    });
  }

  function type(label: string, value: string) {
    act(() => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    });
  }

  function notes() {
    return ['Deviation from the plan', 'What worked', 'What did not'].map((label) => (screen.getByLabelText(label) as HTMLTextAreaElement).value);
  }

  /**
   * Mounts the console on `first`; takeOver() makes ssrun_1's next timer read answer "not live", so the
   * console asks what is live and gets `other`. The earlier plan's read can be held with holdFirstPlan.
   */
  async function mountWithTakeover(
    first: LiveSessionScriptRun,
    other: LiveSessionScriptRun,
    options: { holdFirstPlan?: boolean; patch?: Handlers['patch']; withSession?: boolean; live?: () => LiveSessionScriptRun | null } = {},
  ) {
    let refuse = false;
    let releaseFirstPlan: (() => void) | null = null;
    const base = mockFetch({
      ...(options.withSession === false ? {} : { session }),
      runsGet: () => jsonResponse({ run: options.live ? options.live() : other }),
      patch: options.patch ?? (() => jsonResponse({ run: { ...other, run_state: 'completed', ended_at: 'x' } })),
    });
    const fetchMock = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('script_id=scr-other')) return Promise.resolve(jsonResponse({ script: OTHER_PLAN() }));
      if (url.includes('script_id=scr-friday') && options.holdFirstPlan) {
        return new Promise<Response>((resolve) => { releaseFirstPlan = () => resolve(jsonResponse({ script: scriptDetail() })); });
      }
      if (refuse && url.endsWith('/runs/ssrun_1/timer')) {
        refuse = false;
        return Promise.resolve(jsonResponse({ error: 'SESSION_RUN_NOT_LIVE' }, false, 409));
      }
      return base(input, init);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      render(
        <>
          <SessionScriptLiveDelivery initialRun={first} onSettled={jest.fn()} onRunGone={jest.fn()} />
          <SaveQueueNotice />
        </>,
      );
      await jest.advanceTimersByTimeAsync(0);
    });
    return {
      fetchMock,
      takeOver: async () => {
        refuse = true;
        await wait(10_500);
        expect(refuse).toBe(false);
      },
      releaseFirstPlan: async () => {
        await act(async () => {
          releaseFirstPlan?.();
          await jest.advanceTimersByTimeAsync(0);
        });
      },
    };
  }

  function finishBodies(fetchMock: jest.Mock) {
    return patchCalls(fetchMock).filter((body) => body.action === 'finish');
  }

  it('A-F1: after the takeover the adopted run\'s own plan is read and its blocks are shown, not the first plan\'s', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-2' });
    const { fetchMock, takeOver } = await mountWithTakeover(liveRun(), other);
    expect(screen.getByText('Friday sparring')).toBeInTheDocument();
    await takeOver();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/pilot/session-scripts?script_id=scr-other');
    expect(screen.getByText('Saturday pads')).toBeInTheDocument();
    expect(screen.queryByText('Friday sparring')).toBeNull();
    const text = blockItems().map((item) => item.textContent).join(' | ');
    expect(text).toContain('Pad rounds');
    expect(text).toContain('Cool down walk');
    expect(text).not.toContain('Arrival and wraps');
    expect(text).not.toContain('Add slip and visual response');
  });

  it('A-F1: the first plan\'s read answering after the takeover is dropped; the adopted plan stays', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    const { takeOver, releaseFirstPlan } = await mountWithTakeover(liveRun(), other, { holdFirstPlan: true });
    expect(screen.getByText('Loading the plan...')).toBeInTheDocument();
    await takeOver();
    expect(screen.getByText('Saturday pads')).toBeInTheDocument();
    await releaseFirstPlan();
    expect(screen.getByText('Saturday pads')).toBeInTheDocument();
    expect(screen.queryByText('Friday sparring')).toBeNull();
    expect(blockItems().map((item) => item.textContent).join(' | ')).not.toContain('Arrival and wraps');
  });

  it('A-F1: a run on a plan taken over by a plain session shows no plan at all', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const { takeOver } = await mountWithTakeover(liveRun(), other);
    await takeOver();
    expect(screen.getByText('Plain session')).toBeInTheDocument();
    expect(screen.queryByText('Friday sparring')).toBeNull();
    expect(blockItems().map((item) => item.textContent).join(' | ')).not.toContain('Add slip and visual response');
  });

  it('A-F2: the numbers start fresh, typed notes leave the fields for the older-notes place, and End session sends none of them', async () => {
    // The first plan has not loaded, so its form has the typed Blocks completed box.
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    const { fetchMock, takeOver } = await mountWithTakeover(liveRun(), other, { holdFirstPlan: true });
    await click('End session...');
    type('Blocks completed', '4');
    type('Athletes present', '9');
    act(() => { fireEvent.click(screen.getByLabelText('Reset protocol was used')); });
    type('Deviation from the plan', TYPED.deviation);
    type('What worked', TYPED.worked);
    type('What did not', TYPED.didNot);
    await takeOver();
    // The adopted plan is on screen: its blocks are ticked, and no typed count is left over.
    expect(screen.queryByLabelText('Blocks completed')).toBeNull();
    expect(screen.getByText('Blocks done')).toBeInTheDocument();
    expect((screen.getByLabelText('Athletes present') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Reset protocol was used')).not.toBeChecked();
    expect(notes()).toEqual(['', '', '']);
    const older = screen.getByTestId('older-finish-notes');
    expect(older).toHaveTextContent(EARLIER_SESSION_NOTES_WORDS);
    expect(older).not.toHaveTextContent(OLDER_NOTES_WORDS);
    for (const text of Object.values(TYPED)) expect(older).toHaveTextContent(text);
    await click('Record as completed');
    await wait(0);
    const sent = finishBodies(fetchMock).at(-1)!;
    expect(sent).toBeDefined();
    // The taken-over run is on its first block, so that is the block it reached (WEEKONE-1 PR b).
    expect(sent.blocks_done).toEqual(['ob-1']);
    for (const field of ['blocks_completed', 'athletes_present', 'reset_protocol_used', 'deviation_note', 'what_worked', 'what_did_not']) {
      expect(sent).not.toHaveProperty(field);
    }
    for (const text of Object.values(TYPED)) expect(JSON.stringify(sent)).not.toContain(text);
  });

  it('A-F2: the adopted run\'s own stated count is its athletes present', async () => {
    const plain = liveRun({ script_id: null, current_block_id: null, athletes_present: 12 });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null, athletes_present: 7 });
    const { takeOver } = await mountWithTakeover(plain, other);
    await click('End session...');
    expect((screen.getByLabelText('Athletes present') as HTMLInputElement).value).toBe('12');
    await takeOver();
    expect((screen.getByLabelText('Athletes present') as HTMLInputElement).value).toBe('7');
  });

  it('A-F2: the coach can copy a note back (it is then sent) or clear the older notes (gone)', async () => {
    const plain = liveRun({ script_id: null, current_block_id: null });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const { fetchMock, takeOver } = await mountWithTakeover(plain, other);
    await click('End session...');
    type('What worked', TYPED.worked);
    await takeOver();
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(TYPED.worked);
    await click('Clear older notes');
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    expect(document.body.textContent).not.toContain(TYPED.worked);
    type('What worked', 'Copied back on purpose');
    await click('Record as completed');
    await wait(0);
    expect(finishBodies(fetchMock).at(-1)).toEqual(expect.objectContaining({ what_worked: 'Copied back on purpose' }));
  });

  it('A-F2, #2705 sign-out rule on this path: another account signed in after the takeover sees none of the moved notes, and their End session sends none', async () => {
    const plain = liveRun({ script_id: null, current_block_id: null });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const { fetchMock, takeOver } = await mountWithTakeover(plain, other);
    await click('End session...');
    type('Deviation from the plan', TYPED.deviation);
    type('What did not', TYPED.didNot);
    await takeOver();
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(TYPED.deviation);
    account = 'acct-b';
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    for (const text of Object.values(TYPED)) expect(document.body.textContent).not.toContain(text);
    // Confirmed as the new account: still nothing comes back.
    await wait(0);
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    for (const text of Object.values(TYPED)) expect(document.body.textContent).not.toContain(text);
    await click('Record as completed');
    await wait(0);
    for (const text of Object.values(TYPED)) expect(JSON.stringify(finishBodies(fetchMock))).not.toContain(text);
  });

  it.each(['another session', 'another account'])('what was said about a log goes when %s takes the open panel (SHADOW-LEDGER-1)', async (what) => {
    const { takeOver } = await mountWithTakeover(liveRun(), liveRun({ run_id: 'ssrun_2' }));
    await click('Log an intervention...');
    type('Setting trained in (optional)', 'context:open_floor');
    type('When it started (optional)', 'now');
    if (what === 'another session') await takeOver();
    else {
      account = 'acct-b';
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await jest.advanceTimersByTimeAsync(0);
      });
    }
    expect((screen.getByLabelText('Setting trained in (optional)') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('When it started (optional)') as HTMLSelectElement).value).toBe('');
  });

  // CLASSLINE-1 (33B-F1): while the page checks again who is signed in, the moved notes are hidden, but
  // the coach is told at once that they are kept, with none of their words and no earlier class.
  async function recheckHeld() {
    holdSession = true;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
  }

  async function answerRecheck() {
    holdSession = false;
    await act(async () => {
      for (const answer of heldSessions.splice(0)) answer();
      await jest.advanceTimersByTimeAsync(0);
    });
  }

  async function typedThenTakenOver() {
    const plain = liveRun({ script_id: null, current_block_id: null });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const mounted = await mountWithTakeover(plain, other);
    await click('End session...');
    type('Deviation from the plan', TYPED.deviation);
    type('What worked', TYPED.worked);
    await mounted.takeOver();
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(TYPED.deviation);
    expect(screen.queryByTestId('older-finish-notes-held')).toBeNull();
    return mounted;
  }

  it('CLASSLINE-1 (33B-F1): during the account check, moved notes are said to be kept without their words; the same account gets them back', async () => {
    await typedThenTakenOver();
    await recheckHeld();
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    expect(screen.getByTestId('older-finish-notes-held').textContent).toBe(OLDER_NOTES_HELD_WORDS);
    expect(OLDER_NOTES_HELD_WORDS).toBe('Earlier notes are kept. They show again once the page has checked it is still you.');
    expect(document.body.textContent).not.toContain(EARLIER_SESSION_NOTES_WORDS);
    for (const text of Object.values(TYPED)) expect(document.body.textContent).not.toContain(text);
    await answerRecheck();
    expect(screen.queryByTestId('older-finish-notes-held')).toBeNull();
    const older = screen.getByTestId('older-finish-notes');
    expect(older).toHaveTextContent(EARLIER_SESSION_NOTES_WORDS);
    expect(older).toHaveTextContent(TYPED.deviation);
    expect(older).toHaveTextContent(TYPED.worked);
  });

  it('CLASSLINE-1 (33B-F1): a different account confirmed after the check gets neither the notes nor the kept line, and its End session sends none', async () => {
    const { fetchMock } = await typedThenTakenOver();
    await recheckHeld();
    expect(screen.getByTestId('older-finish-notes-held').textContent).toBe(OLDER_NOTES_HELD_WORDS);
    account = 'acct-b';
    await answerRecheck();
    await wait(0);
    expect(screen.queryByTestId('older-finish-notes-held')).toBeNull();
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    for (const text of Object.values(TYPED)) expect(document.body.textContent).not.toContain(text);
    await click('Record as completed');
    await wait(0);
    for (const text of Object.values(TYPED)) expect(JSON.stringify(finishBodies(fetchMock))).not.toContain(text);
  });

  // OVERWATCH comment 7701280397 on #2783: older kept notes alone, behind a closed form, when the tablet
  // wakes to no live run while the account check is still out.
  async function olderOnlyThenWokenToNoRun() {
    let live: LiveSessionScriptRun | null = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const plain = liveRun({ script_id: null, current_block_id: null });
    const mounted = await mountWithTakeover(plain, live, { live: () => live });
    await click('End session...');
    type('What worked', TYPED.worked);
    await mounted.takeOver();
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(TYPED.worked);
    await click('Keep delivering');
    expect(screen.queryByLabelText('What worked')).toBeNull();
    live = null;
    await wait(5_000);
    await recheckHeld();
    return mounted;
  }

  it('LIVECLASS-1: only older notes held, the form closed, woken to no live run during the account check: the console stays, the form opens, the notes come back', async () => {
    await olderOnlyThenWokenToNoRun();
    expect(screen.getByTestId('run-not-live-here')).toBeInTheDocument();
    expect(screen.getByLabelText('What worked')).toBeInTheDocument();
    expect(screen.getByTestId('older-finish-notes-held').textContent).toBe(OLDER_NOTES_HELD_WORDS);
    expect(document.body.textContent).not.toContain(TYPED.worked);
    await answerRecheck();
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent(TYPED.worked);
    expect(screen.getByTestId('run-not-live-here')).toBeInTheDocument();
  });

  it('LIVECLASS-1: the same, and a different account answers the check: the older notes still go', async () => {
    await olderOnlyThenWokenToNoRun();
    expect(screen.getByTestId('older-finish-notes-held').textContent).toBe(OLDER_NOTES_HELD_WORDS);
    account = 'acct-b';
    await answerRecheck();
    await wait(0);
    expect(screen.queryByTestId('older-finish-notes-held')).toBeNull();
    expect(screen.queryByTestId('older-finish-notes')).toBeNull();
    expect(document.body.textContent).not.toContain(TYPED.worked);
  });

  it('A-F2: notes the adopted run already had kept come back into its fields as its own; the earlier run\'s typed notes go below as the earlier session\'s', async () => {
    const plain = liveRun({ script_id: null, current_block_id: null });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const { takeOver } = await mountWithTakeover(plain, other);
    await click('End session...');
    type('What worked', TYPED.worked);
    act(() => {
      keepFinishNotes('ssrun_2', { deviation_note: 'Kept for the adopted run', what_worked: '', what_did_not: '' }, {}, saveQueueGeneration());
    });
    await takeOver();
    expect(notes()).toEqual(['Kept for the adopted run', '', '']);
    const older = screen.getByTestId('older-finish-notes');
    expect(older).toHaveTextContent(EARLIER_SESSION_NOTES_WORDS);
    expect(older).toHaveTextContent(TYPED.worked);
    expect(older).not.toHaveTextContent('Kept for the adopted run');
  });

  it('A-F2: older text of the earlier run, with nothing typed, is carried to the adopted run as the earlier session\'s', async () => {
    const plain = liveRun({ script_id: null, current_block_id: null });
    const other = liveRun({ run_id: 'ssrun_2', script_id: null, current_block_id: null });
    const { takeOver } = await mountWithTakeover(plain, other);
    await click('End session...');
    act(() => {
      keepFinishNotes('ssrun_1', { deviation_note: '', what_worked: '', what_did_not: '' }, { what_worked: 'Older text only' }, saveQueueGeneration());
    });
    await wait(0);
    expect(screen.getByTestId('older-finish-notes')).toHaveTextContent('Older text only');
    await takeOver();
    expect(notes()).toEqual(['', '', '']);
    const older = screen.getByTestId('older-finish-notes');
    expect(older).toHaveTextContent('Older text only');
    expect(older).toHaveTextContent(EARLIER_SESSION_NOTES_WORDS);
  });

  it('interventions logged against the earlier run are not listed as logged in the adopted run', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    const { takeOver } = await mountWithTakeover(liveRun(), other);
    await click('Log an intervention...');
    await act(async () => {
      fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath-1' } });
      fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    });
    await click('Log intervention');
    await wait(0);
    expect(screen.getByText('logged')).toBeInTheDocument();
    await takeOver();
    expect(screen.queryByText('logged')).toBeNull();
  });

  // WEEKONE-1 PR b (reviewer): a kept move of the earlier run whose first send landed, resent after the
  // takeover, is answered as replayed with no run (that run is no longer live). It is that run's move:
  // it does not touch the adopted run's blocks reached (End session's ticks).
  it('a kept move of the earlier run saved after a takeover leaves the adopted run\'s ticks alone', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    let online = false;
    const { takeOver } = await mountWithTakeover(liveRun(), other, {
      patch: () => {
        if (!online) throw new TypeError('Failed to fetch');
        return jsonResponse({ run: null, replayed: true });
      },
    });
    await click('Next block');
    await takeOver();
    online = true;
    await wait(RESEND_MS * 2);
    expect(patchCalls(global.fetch as unknown as jest.Mock).filter((call) => call.action === 'advance').length).toBeGreaterThan(1);
    await click('End session...');
    expect((screen.getAllByRole('checkbox', { name: /min · / }) as HTMLInputElement[]).map((box) => box.checked)).toEqual([true, false]);
  });

  it('a pause still kept for the earlier run does not show as asked of the adopted run', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    const { takeOver } = await mountWithTakeover(liveRun(), other, {
      patch: () => { throw new TypeError('Failed to fetch'); },
    });
    await click('Pause session');
    // Kept and waiting: the next tap works from what was asked.
    expect(screen.getByRole('button', { name: /Resume session/ })).toBeInTheDocument();
    await takeOver();
    expect(screen.getByRole('button', { name: /Pause session/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resume session/ })).toBeNull();
  });

  it('the round timer reads the adopted run\'s own timer', async () => {
    const other = liveRun({ run_id: 'ssrun_2', script_id: 'scr-other', current_block_id: 'ob-1' });
    const { fetchMock, takeOver } = await mountWithTakeover(liveRun(), other);
    const before = fetchMock.mock.calls.length;
    await takeOver();
    const since = fetchMock.mock.calls.slice(before).map(([url]) => String(url));
    expect(since).toContain('/api/pilot/session-scripts/runs/ssrun_2/timer');
  });
});

// LIVEMIN-1 PR b: a step with no set minutes never shows its placeholder minutes on the class screen:
// the current block's plaque, the running order list, and the "Blocks done" ticks in End session.
// In a plan that holds such a step, every other step shows its own length.
describe('a plan with a step that has no set minutes (LIVEMIN-1)', () => {
  const UNSET_DETAIL = scriptDetail({
    blocks: [
      block('blk-1', 1, 'Arrival and wraps', { minutes_set: true }),
      block('blk-2', 2, 'Sparring', { start_offset_min: 10, end_offset_min: 15, minutes_set: false, contact_level: 'controlled_sparring' }),
      block('blk-3', 3, 'Inside work', { start_offset_min: 10, end_offset_min: 15, minutes_set: false, contact_level: 'none' }),
      block('blk-4', 4, 'Bag work', { start_offset_min: 15, end_offset_min: 23, minutes_set: true }),
    ],
  });
  const plaque = (item: HTMLElement) => item.querySelector('.plaque')?.textContent;

  it('the current block\'s plaque and the running order show the words and the own lengths, never a range', async () => {
    await renderLive(liveRun(), { detail: () => jsonResponse({ script: UNSET_DETAIL }) });

    expect(plaque(screen.getByText('Current block').parentElement as HTMLElement)).toBe('You set the time');
    const order = screen.getByRole('heading', { name: 'All blocks, in running order' }).nextElementSibling as HTMLElement;
    expect(Array.from(order.children).map((item) => plaque(item as HTMLElement))).toEqual(['10 min', 'You set the time', 'No set time', '8 min']);
    expect(screen.queryByText(/\d+-\d+ min/)).toBeNull();
  });

  it('the "Blocks done" ticks in End session show the same words', async () => {
    await renderLive(liveRun(), { detail: () => jsonResponse({ script: UNSET_DETAIL }) });

    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    expect(screen.getAllByRole('checkbox', { name: / · / }).map((box) => box.getAttribute('aria-label') ?? box.closest('label')?.textContent)).toEqual([
      '10 min · Arrival and wraps',
      'You set the time · Sparring',
      'No set time · Inside work',
      '8 min · Bag work',
    ]);
  });
});
