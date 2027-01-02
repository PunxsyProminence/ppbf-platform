/**
 * @jest-environment jsdom
 */

/**
 * The wall runs unattended for twelve hours in front of the whole gym, so what
 * these tests pin is mostly what happens when something goes wrong: it refreshes
 * itself, it never blanks, it never prints an error, and it stops asserting who
 * is in the room once its data is too old to be true.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';

import { OrganizationProfileProvider } from '@/components/OrganizationProfileProvider';
import { PPBF_PROFILE } from '@/src/testing/organizationProfileFixtures';

import WallDisplay, {
  WALL_ABANDON_MS,
  WALL_POLL_MS,
  WALL_STALE_MS,
  boardHealth,
  floorDensity,
  formatClock,
  keepDailySaying,
  nextPollDelayMs,
  PAIR_MESSAGES,
  parseTimestamp,
  publicToBoard,
  submitPairCode,
  withoutPeople,
} from './WallDisplay';
import type { WallBoard, WallPublicBoard } from '@/src/server/pilot/wallDisplay';
import * as sayings from './gymSayings';
// The app's gymSayings re-exports the package through non-configurable getters, so the spy goes on the package itself.
import * as packageSayings from 'gym-tv-timer/gymSayings';
import { GYM_SAYINGS } from './gymSayings';

function board(over: Partial<WallBoard> = {}): WallBoard {
  return {
    generated_at: '2026-08-03T18:30:00.000Z',
    gym_day: '2026-08-03',
    time_zone: 'America/New_York',
    name_mode: 'initials',
    sessions: [],
    on_floor: [],
    on_floor_total: 0,
    marquee: [],
    notice: null,
    ...over,
  };
}

/* One answer for every URL. The paired read, GET /api/pilot/tv/session, is
   asked first on every poll, and a response with no status is not a 401 -- so
   a fixture built this way stands in for a PAIRED television, and the board it
   carries is rendered in full. The unpaired path is exercised by respondByUrl
   below. */
function respondWith(payload: unknown, ok = true) {
  return jest.fn().mockResolvedValue({
    ok,
    json: async () => payload,
  } as unknown as Response);
}

function publicBoard(over: Partial<WallPublicBoard> = {}): WallPublicBoard {
  return {
    scope: 'public',
    generated_at: '2026-08-03T18:30:00.000Z',
    gym_day: '2026-08-03',
    time_zone: 'America/New_York',
    sessions: [],
    on_floor_total: 0,
    notice: null,
    ...over,
  };
}

/** An UNPAIRED television: the paired read answers 401, the public read answers with `pub`. */
function respondByUrl(pub: unknown, pubOk = true) {
  return jest.fn().mockImplementation(async (url: string) => {
    if (url.includes('/api/pilot/tv/session')) {
      return { ok: false, status: 401, json: async () => ({ error: 'TV_NOT_PAIRED' }) } as unknown as Response;
    }
    return { ok: pubOk, status: pubOk ? 200 : 503, json: async () => pub } as unknown as Response;
  });
}

let fetchMock: jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-08-03T18:30:00.000Z'));
  fetchMock = respondWith({ ok: true, board: board() });
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** Let the pending fetch promise chain settle inside act(). */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/* --------------------------------------------------------------- policy -- */

describe('refresh policy', () => {
  it('polls on a steady interval while things are working', () => {
    expect(nextPollDelayMs(0)).toBe(WALL_POLL_MS);
  });

  it('comes back FASTER after a failure, not slower', () => {
    // The point is the screen recovering the moment the network does. The ramp
    // only exists so a genuinely dead backend is not hammered forever.
    expect(nextPollDelayMs(1)).toBe(5_000);
    expect(nextPollDelayMs(2)).toBe(10_000);
    expect(nextPollDelayMs(3)).toBe(20_000);
  });

  it('never backs off past the steady interval', () => {
    for (const failures of [4, 8, 40, 4000]) {
      expect(nextPollDelayMs(failures)).toBe(WALL_POLL_MS);
    }
  });
});

describe('board health', () => {
  const t = 1_000_000;

  it('is fresh right after a good read', () => {
    expect(boardHealth(t, t + 1_000)).toBe('fresh');
  });

  it('goes stale, then stops claiming altogether', () => {
    expect(boardHealth(t, t + WALL_STALE_MS)).toBe('stale');
    expect(boardHealth(t, t + WALL_ABANDON_MS)).toBe('abandoned');
  });

  it('reports never when no read has ever landed', () => {
    expect(boardHealth(null, t)).toBe('never');
  });
});

describe('timestamps', () => {
  it('reads the non-ISO form Postgres hands back for a timestamptz', () => {
    expect(parseTimestamp('2026-08-03 17:00:00+00')?.toISOString()).toBe('2026-08-03T17:00:00.000Z');
  });

  it('returns an em dash rather than "Invalid Date" at sixty pixels', () => {
    expect(parseTimestamp('whenever')).toBeNull();
    expect(formatClock('whenever')).toBe('—');
    expect(formatClock(null)).toBe('—');
  });
});

/* ------------------------------------------------------------ behaviour -- */

describe('WallDisplay', () => {
  it('reads the board once on mount and again on the interval, with nobody touching it', async () => {
    render(<WallDisplay />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The paired read goes first, with the device cookie.
    expect(fetchMock.mock.calls[0][0]).toContain('/api/pilot/tv/session');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'include' });

    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the gym\'s name and a clock before any data has arrived', () => {
    // The standing state. It must be true without a network, because that is
    // the one moment it has to carry the room on its own.
    fetchMock.mockImplementation(() => new Promise(() => {}));
    render(<OrganizationProfileProvider profile={PPBF_PROFILE}><WallDisplay /></OrganizationProfileProvider>);
    expect(screen.getByText(/Punxsy Prominence/i)).toBeTruthy();
    expect(screen.getByText(/coming up/i)).toBeTruthy();
  });

  it('never puts an error, a status code or a stack trace on the wall', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED 10.0.0.4:5432'));
    const { container } = render(<WallDisplay />);
    await settle();

    const text = container.textContent ?? '';
    expect(text).not.toMatch(/error|failed|econnrefused|undefined|NaN|5432|503/i);
    expect(screen.getByText(/reconnecting|coming up/i)).toBeTruthy();
  });

  it('keeps the last good board on screen when a read fails, and dates it', async () => {
    render(<WallDisplay />);
    await settle();

    fetchMock.mockRejectedValue(new Error('network'));
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();

    // Still the board, not a blank screen -- and honest about its age.
    expect(screen.getByText(/On the floor/i)).toBeTruthy();
    expect(screen.getByText(/^As of /)).toBeTruthy();
  });

  it('retries five seconds after a failure rather than waiting out the full interval', async () => {
    render(<WallDisplay />);
    await settle();
    fetchMock.mockRejectedValue(new Error('network'));

    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('stops naming who is in the room once the board is too old to be true', async () => {
    fetchMock = respondWith({
      ok: true,
      board: board({
        on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
        on_floor_total: 1,
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WallDisplay />);
    await settle();
    expect(screen.getByText('M.R.')).toBeTruthy();

    // A list from forty minutes ago is not stale, it is false: it names a child
    // as being in a room they may have left.
    fetchMock.mockRejectedValue(new Error('network'));
    await act(async () => {
      jest.advanceTimersByTime(WALL_ABANDON_MS + 1_000);
    });
    await settle();

    await waitFor(() => expect(screen.queryByText('M.R.')).toBeNull());
    expect(screen.getByText(/reconnecting/i)).toBeTruthy();
  });

  it('treats a 200 that is not ok:true as a failure rather than rendering nothing', async () => {
    fetchMock = respondWith({ ok: false, error: 'The board is unavailable.' });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.textContent).not.toContain('unavailable');
    expect(screen.getByText(/coming up/i)).toBeTruthy();
  });

  it('does not ship a build-time clock in the prerendered HTML', () => {
    // /wall prerenders. A clock initialised from Date.now() is BUILD time, so
    // the shipped HTML carried a fixed date and every browser showed that stale
    // instant until hydration -- on the one screen in the building whose entire
    // job is to be true. The masthead holds space instead and the first tick
    // fills it.
    // The gym's name comes from the root layout's provider (lane L31).
    const html = renderToStaticMarkup(<OrganizationProfileProvider profile={PPBF_PROFILE}><WallDisplay /></OrganizationProfileProvider>);
    expect(html).toContain('Punxsy Prominence');
    expect(html).not.toMatch(/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/);
    expect(html).not.toMatch(/\d{1,2}:\d{2}\s?(AM|PM)/i);
  });

  it('does not stack up polls when the television wakes the tab', async () => {
    // A visibilitychange arriving mid-request used to start a second poll; both
    // finished, both scheduled a timer, and only the later one was tracked --
    // so the orphan kept firing and the wall doubled its request rate every
    // time the TV woke up.
    let release: (() => void) | undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, json: async () => ({ ok: true, board: board() }) } as unknown as Response);
        }),
    );

    render(<WallDisplay />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      for (let i = 0; i < 5; i += 1) document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      release?.();
      await Promise.resolve();
    });
    await settle();

    // And the single timer that was scheduled is the only one still running.
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true, board: board() }) } as unknown as Response);
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops polling when the display unmounts', async () => {
    const { unmount } = render(<WallDisplay />);
    await settle();
    unmount();

    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS * 4);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------- paired, or public --- */

/* OD-2026-10-07-008 (Jason, "Paired gym TV only"): the public address shows
   today's classes and a head count only; initials and milestones go only to a
   TV paired with a code. The server enforces that (wall/route.test.ts,
   tv/session/route.test.ts). These pin the screen's half: which read it makes,
   and that nothing on the public channel can put a name up even if it tried. */
describe('paired or public', () => {
  it('an unpaired television falls back to the public read and shows a head count, no names, no marquee', async () => {
    fetchMock = respondByUrl({ ok: true, board: publicBoard({ on_floor_total: 7 }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/pilot/tv/session');
    expect(fetchMock.mock.calls[1][0]).toContain('/api/pilot/wall');
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ credentials: 'omit' });

    expect(screen.getByText(/7 people training/i)).toBeTruthy();
    expect(container.querySelector('.wall-floor-list')).toBeNull();
    expect(container.querySelector('.marquee-run')).toBeNull();
    // A 401 is "not paired", not "down": the board is live.
    expect(screen.getByText('Live')).toBeTruthy();
  });

  it('a name that somehow arrives on the public channel is never rendered', async () => {
    // Belt and braces. The server cannot produce this payload (the type has no
    // on_floor, and wall/route.test.ts proves the serialized body carries no
    // name); if it ever did, the fold drops it here as well.
    const smuggled = { ...publicBoard({ on_floor_total: 1 }), on_floor: [{ key: 'k1', name: 'Marcus Ruiz', visibility: 'full_name' }], marquee: [{ key: 'k1-34', name: 'Marcus Ruiz', visibility: 'full_name', milestone: 34, crossed_on: '2026-08-03' }] };
    fetchMock = respondByUrl({ ok: true, board: smuggled });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();

    expect(container.textContent).not.toContain('Marcus');
    expect(screen.getByText(/1 person training/i)).toBeTruthy();
  });

  it('a public payload without scope: public is refused as a board', async () => {
    fetchMock = respondByUrl({ ok: true, board: board({ on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }], on_floor_total: 1 }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.textContent).not.toContain('M.R.');
    expect(screen.getByText(/coming up/i)).toBeTruthy();
  });

  it('a paired television renders the full board, initials and marquee included', async () => {
    fetchMock = respondWith({
      tv: { tv_name: 'Gym main' },
      session: null,
      board: board({
        on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
        on_floor_total: 1,
        marquee: [{ key: 'k1-13', name: 'M.R.', visibility: 'initials', milestone: 13, crossed_on: '2026-08-02' }],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WallDisplay />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText('M.R.').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('13').length).toBeGreaterThan(0);
  });

  it('an unpaired television whose public read fails is a failure, not a blank claim', async () => {
    fetchMock = respondByUrl({ ok: false, error: 'The board is unavailable.' }, false);
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.textContent).not.toContain('unavailable');
    expect(screen.getByText(/coming up/i)).toBeTruthy();
  });

  it('a television that is told it is no longer paired drops the people at once, even when the public read fails', async () => {
    // Paired first: names and a marquee are up.
    fetchMock = respondWith({
      tv: { tv_name: 'Gym main' },
      session: null,
      board: board({
        sessions: [{ key: 'c1', title: 'Youth Boxing', start_at: '2026-08-03T22:00:00.000Z', end_at: '2026-08-03T23:00:00.000Z', location: 'Floor', state: 'upcoming', on_floor: 1 }],
        on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
        on_floor_total: 1,
        marquee: [{ key: 'k1-13', name: 'M.R.', visibility: 'initials', milestone: 13, crossed_on: '2026-08-02' }],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();
    expect(screen.getAllByText('M.R.').length).toBeGreaterThan(0);

    // Then a coach presses Disconnect: 401, and the public read is down too.
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/pilot/tv/session')) {
        return { ok: false, status: 401, json: async () => ({ error: 'TV_NOT_PAIRED' }) } as unknown as Response;
      }
      throw new Error('network');
    });
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();

    expect(container.textContent).not.toContain('M.R.');
    expect(container.querySelector('.marquee-run')).toBeNull();
    // The rest of the last board stays, dated: classes, count, and the age.
    expect(screen.getByText('Youth Boxing')).toBeTruthy();
    expect(screen.getByText(/1 person training/i)).toBeTruthy();
    expect(screen.getByText(/^As of /)).toBeTruthy();
  });

  it('a plain failure of the paired read keeps the last paired board, people included', async () => {
    // Not a 401: the server did not say "not paired", it said nothing. A
    // paired screen that flipped to the public board on one dropped packet
    // would blink names on and off all evening.
    fetchMock = respondWith({
      tv: { tv_name: 'Gym main' },
      session: null,
      board: board({ on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }], on_floor_total: 1 }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();

    fetchMock.mockRejectedValue(new Error('network'));
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(screen.getByText('M.R.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('withoutPeople keeps everything but the people', () => {
    const full = board({
      on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
      on_floor_total: 3,
      marquee: [{ key: 'k1-13', name: 'M.R.', visibility: 'initials', milestone: 13, crossed_on: '2026-08-02' }],
      notice: { message: 'Open mat.', author: 'Coach', posted_at: '2026-08-01T12:00:00.000Z' },
    });
    expect(withoutPeople(full)).toEqual({ ...full, name_mode: 'off', on_floor: [], marquee: [] });
  });

  it('publicToBoard carries the public fields and nothing else', () => {
    const folded = publicToBoard(publicBoard({ on_floor_total: 4, notice: { message: 'Open mat.', author: 'Coach', posted_at: '2026-08-01T12:00:00.000Z' } }));
    expect(folded).toEqual({
      generated_at: '2026-08-03T18:30:00.000Z',
      gym_day: '2026-08-03',
      time_zone: 'America/New_York',
      name_mode: 'off',
      sessions: [],
      on_floor: [],
      on_floor_total: 4,
      marquee: [],
      notice: { message: 'Open mat.', author: 'Coach', posted_at: '2026-08-01T12:00:00.000Z' },
    });
  });
});

/* ------------------------------------------------------------ pair box --- */

/* The one control on the wall, and only while the screen is not paired. */
describe('the pair box', () => {
  /** Unpaired until a code is accepted; then the paired read answers. */
  function respondPairable(pairStatus = 200) {
    let pairedNow = false;
    return jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/pilot/tv/pair')) {
        if (pairStatus === 200) pairedNow = true;
        return { ok: pairStatus === 200, status: pairStatus, json: async () => ({ error: 'TV_PAIR_CODE_REJECTED: internal detail' }) } as unknown as Response;
      }
      if (url.includes('/api/pilot/tv/session')) {
        if (!pairedNow) return { ok: false, status: 401, json: async () => ({ error: 'TV_NOT_PAIRED' }) } as unknown as Response;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tv: { tv_name: 'Gym main' },
            session: null,
            board: board({ on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }], on_floor_total: 1 }),
            board_status: 'ok',
          }),
        } as unknown as Response;
      }
      void init;
      return { ok: true, status: 200, json: async () => ({ ok: true, board: publicBoard({ on_floor_total: 1 }) }) } as unknown as Response;
    });
  }

  it('is absent before the first read answers, and on a paired screen', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { container, unmount } = render(<WallDisplay />);
    expect(container.querySelector('form')).toBeNull();
    unmount();

    fetchMock = respondWith({ tv: { tv_name: 'Gym main' }, session: null, board: board(), board_status: 'ok' });
    global.fetch = fetchMock as unknown as typeof fetch;
    const paired = render(<WallDisplay />);
    await settle();
    expect(paired.container.querySelector('form')).toBeNull();
  });

  it('on an unpaired screen it is exactly one code field and one button', async () => {
    fetchMock = respondByUrl({ ok: true, board: publicBoard() });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();
    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(container.querySelectorAll('button')).toHaveLength(1);
    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
  });

  it('an accepted code posts with the cookie, re-reads at once, and the box goes away with the names up', async () => {
    fetchMock = respondPairable();
    global.fetch = fetchMock as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();

    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'ab3-4cd' } });
    fireEvent.click(screen.getByText('Pair'));
    await settle();
    await settle();

    const pairCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/pilot/tv/pair'));
    expect(pairCall).toBeDefined();
    expect(pairCall?.[1]).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(JSON.parse(String((pairCall?.[1] as RequestInit).body))).toEqual({ code: 'AB3-4CD' });

    await waitFor(() => expect(screen.getByText('M.R.')).toBeTruthy());
    expect(container.querySelector('form')).toBeNull();
  });

  it('a refused code says one fixed line, never the server\'s text', async () => {
    fetchMock = respondPairable(404);
    global.fetch = fetchMock as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();

    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: 'ZZZZZZ' } });
    fireEvent.click(screen.getByText('Pair'));
    await settle();
    await settle();

    expect(screen.getByRole('status').textContent).toBe(PAIR_MESSAGES.rejected);
    expect(container.textContent).not.toMatch(/internal detail|TV_PAIR|error/i);
    // Still unpaired, still the box.
    expect(container.querySelector('form')).not.toBeNull();
  });

  it('submitPairCode maps every answer to a fixed outcome', async () => {
    const answers: Array<[number, string]> = [[200, 'paired'], [400, 'invalid'], [404, 'rejected'], [429, 'limited'], [500, 'unavailable']];
    for (const [status, outcome] of answers) {
      global.fetch = jest.fn().mockResolvedValue({ ok: status === 200, status, json: async () => ({}) }) as unknown as typeof fetch;
      expect(await submitPairCode('', 'ABC234')).toBe(outcome);
    }
    global.fetch = jest.fn().mockRejectedValue(new Error('network')) as unknown as typeof fetch;
    expect(await submitPairCode('', 'ABC234')).toBe('unavailable');
  });
});

/* --------------------------------------------------------- empty states -- */

describe('empty states', () => {
  async function renderBoard(over: Partial<WallBoard>) {
    fetchMock = respondWith({ ok: true, board: board(over) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const view = render(<WallDisplay />);
    await settle();
    return view;
  }

  it('says the gym is empty rather than showing a blank panel', async () => {
    await renderBoard({});
    expect(screen.getByText(/Nobody is marked here yet today/i)).toBeTruthy();
  });

  it('says the schedule is empty rather than showing a blank panel', async () => {
    await renderBoard({});
    expect(screen.getByText(/Nothing on the schedule/i)).toBeTruthy();
  });

  it('reports a headcount without names when the operator has names switched off', async () => {
    await renderBoard({ name_mode: 'off', on_floor: [], on_floor_total: 7 });
    expect(screen.getByText(/7 people training/i)).toBeTruthy();
  });

  it('steps the floor names down the ladder as the room fills, instead of clipping', async () => {
    // Overflow:hidden on the list would hide the last row rather than report
    // it, which is a list that lies about who is in the room.
    expect(floorDensity(1)).toBe('roomy');
    expect(floorDensity(8)).toBe('roomy');
    expect(floorDensity(9)).toBe('dense');
    expect(floorDensity(15)).toBe('packed');

    const { container } = await renderBoard({
      on_floor: Array.from({ length: 15 }, (_, i) => ({ key: `k${i}`, name: 'M.R.', visibility: 'initials' as const })),
      on_floor_total: 15,
    });
    expect(container.querySelector('.wall-floor-list')?.getAttribute('data-density')).toBe('packed');
  });

  it('reports the people it could not fit rather than dropping them silently', async () => {
    await renderBoard({
      on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
      on_floor_total: 24,
    });
    expect(screen.getByText('+23 more')).toBeTruthy();
    expect(screen.getByText('24')).toBeTruthy();
  });

  // Jason 2026-10-03 (Q2 A): "Nothing posted today" is a claim only a board
  // that was read can make. Before any read lands, or once the board is too
  // old to be true, the slot stays empty (#991 class, Lane 14 batch 8 B4).
  it('does not say "Nothing posted today" before any board has been read', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    render(<WallDisplay />);
    expect(screen.getByText(/coming up/i)).toBeTruthy();
    expect(screen.queryByText(/Nothing posted today/i)).toBeNull();
  });

  it('does not say "Nothing posted today" when the read failed', async () => {
    fetchMock.mockRejectedValue(new Error('network'));
    render(<WallDisplay />);
    await settle();
    expect(screen.queryByText(/Nothing posted today/i)).toBeNull();
  });

  // Jason 2026-10-03: "when nothing useful is on screen when loading it should
  // have a quote and a loading ... under the quote these can be gym quotes".
  it('puts one of the gym\'s own sayings up, with the status under it, while there is no board', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    render(<WallDisplay />);
    const saying = screen.getByTestId('wall-standing-saying');
    expect(GYM_SAYINGS.map((s) => s.line)).toContain(saying.textContent);
    const status = screen.getByText(/The board is coming up/);
    // The status sits under the saying, not above it.
    expect(saying.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('stops saying "Nothing posted today" once the board is too old to be true', async () => {
    render(<WallDisplay />);
    await settle();
    expect(screen.getByText(/Nothing posted today/i)).toBeTruthy();

    fetchMock.mockRejectedValue(new Error('network'));
    await act(async () => {
      jest.advanceTimersByTime(WALL_ABANDON_MS + 1_000);
    });
    await settle();

    await waitFor(() => expect(screen.queryByText(/Nothing posted today/i)).toBeNull());
    expect(screen.getByText(/reconnecting/i)).toBeTruthy();
  });

  it('drops the saying once the board is up', async () => {
    await renderBoard({});
    expect(screen.queryByTestId('wall-standing-saying')).toBeNull();
  });

  it('keeps the gym\'s voice slot even when nothing is posted', async () => {
    // The slot is the point: an empty line is the gym choosing to say nothing
    // today, which is a different thing from the slot not existing.
    await renderBoard({});
    expect(screen.getByText(/Nothing posted today/i)).toBeTruthy();
  });

  it('prints a posted notice and credits whoever posted it', async () => {
    await renderBoard({
      notice: { message: 'Closed Monday for the holiday.', author: 'Coach Dan · coach', posted_at: '2026-08-01T12:00:00.000Z' },
    });
    expect(screen.getByText('Closed Monday for the holiday.')).toBeTruthy();
    expect(screen.getByText(/Coach Dan/)).toBeTruthy();
  });

  it('keeps the marquee band and puts one of the gym\'s own lines up when nobody has crossed anything', async () => {
    // The band never appears and disappears -- that would reflow the whole
    // board -- and what it says while it is idle is a real saying off the
    // wall, on the screen the DNA calls the eggs' primary home.
    const { container } = await renderBoard({});
    expect(container.querySelector('.marquee')).not.toBeNull();
    const line = container.querySelector('.marquee-idle-line')?.textContent ?? '';
    expect(GYM_SAYINGS.some((saying) => line.includes(saying.line))).toBe(true);
  });

  it('says the same thing all day, and a different day may say something else', async () => {
    // A wall that changes between two loads of the same day is a slot machine
    // in front of forty people. Deterministic per gym day, never random.
    const a = await renderBoard({ gym_day: '2026-08-03' });
    const first = a.container.querySelector('.marquee-idle-line')?.textContent;
    a.unmount();
    const b = await renderBoard({ gym_day: '2026-08-03' });
    expect(b.container.querySelector('.marquee-idle-line')?.textContent).toBe(first);
  });

  it('falls back to the ladder rather than an empty band if the gym has no lines', async () => {
    // gymSayings.ts is built to render nothing rather than borrow somebody
    // else's words, and a blank strip across a television is not an option.
    const spy = jest.spyOn(packageSayings, 'pickSaying').mockReturnValue(null);
    try {
      await renderBoard({});
      expect(screen.getByText('5 · 13 · 34 · 89 · 233')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it('puts a crossing up with the name the server decided on, and nothing more', async () => {
    const { container } = await renderBoard({
      marquee: [{ key: 'k1-34', name: 'Marcus', visibility: 'first_name', milestone: 34, crossed_on: '2026-08-03' }],
    });
    expect(screen.getAllByText('Marcus').length).toBeGreaterThan(0);
    expect(screen.getAllByText('34').length).toBeGreaterThan(0);
    // The travelling loop needs the run twice; the echo is hidden from readers.
    expect(container.querySelectorAll('.marquee-run')).toHaveLength(2);
    expect(container.querySelector('.marquee-run[aria-hidden="true"]')).not.toBeNull();
  });
});

describe('the idle band reads the gym\'s quote library on a paired TV (#1462 Q-A)', () => {
  const LIBRARY = [
    { quote_text: 'FLOAT LIKE A BUTTERFLY, STING LIKE A BEE.', speaker: 'Muhammad Ali', shown: ['anywhere'] },
    { quote_text: 'AMPLECTERE MISERIAM', speaker: 'the wall', shown: ['anywhere'] },
  ];
  const asSayings = LIBRARY.map((q) => ({ line: q.quote_text, said_by: q.speaker, shown: ['anywhere' as const] }));

  async function renderPaired(quotes: unknown) {
    fetchMock = respondWith({ board: board({ gym_day: '2026-08-03' }), board_status: 'ok', quotes });
    global.fetch = fetchMock as unknown as typeof fetch;
    const view = render(<WallDisplay />);
    await settle();
    return view;
  }

  it('a paired TV says a line from the library, attributed, on the gym day seed', async () => {
    const { container } = await renderPaired(LIBRARY);
    const expected = sayings.pickSaying('anywhere', '2026-08-03', asSayings)!;
    const line = container.querySelector('.marquee-idle-line')?.textContent ?? '';
    expect(line).toContain(expected.line);
    expect(line).toContain(expected.said_by);
    expect(GYM_SAYINGS.some((saying) => line.includes(saying.line))).toBe(false);
  });

  it('the same day says the same library line on every poll', async () => {
    const { container } = await renderPaired(LIBRARY);
    const first = container.querySelector('.marquee-idle-line')?.textContent;
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(container.querySelector('.marquee-idle-line')?.textContent).toBe(first);
  });

  it('a failed quotes read (null) keeps the line it had: no flip for one poll', async () => {
    const { container } = await renderPaired(LIBRARY);
    const first = container.querySelector('.marquee-idle-line')?.textContent;
    fetchMock = respondWith({ board: board({ gym_day: '2026-08-03' }), board_status: 'ok', quotes: null });
    global.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(fetchMock).toHaveBeenCalled();
    expect(container.querySelector('.marquee-idle-line')?.textContent).toBe(first);
    expect(first).toContain(sayings.pickSaying('anywhere', '2026-08-03', asSayings)!.line);
  });

  it('an admin adding or switching off another quote mid-day does not change the line on the wall (#1462)', async () => {
    const picked = sayings.pickSaying('anywhere', '2026-08-03', asSayings)!;
    const { container } = await renderPaired(LIBRARY);
    expect(container.querySelector('.marquee-idle-line')?.textContent).toContain(picked.line);

    const others = LIBRARY.filter((q) => q.quote_text !== picked.line);
    const reshaped = [
      { quote_text: 'A NEW LINE ADDED AT NOON.', speaker: 'Coach Dan', shown: ['anywhere'] },
      { quote_text: 'AND ANOTHER.', speaker: 'Coach Dan', shown: ['anywhere'] },
      LIBRARY.find((q) => q.quote_text === picked.line)!,
      ...others.slice(1),
    ];
    fetchMock = respondWith({ board: board({ gym_day: '2026-08-03' }), board_status: 'ok', quotes: reshaped });
    global.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => {
      jest.advanceTimersByTime(WALL_POLL_MS);
    });
    await settle();
    expect(container.querySelector('.marquee-idle-line')?.textContent).toContain(picked.line);
  });

  it.each([
    ['empty', []],
    ['missing on the first read', undefined],
  ])('an %s library falls back to the gym\'s own sayings', async (_label, quotes) => {
    const { container } = await renderPaired(quotes);
    const line = container.querySelector('.marquee-idle-line')?.textContent ?? '';
    expect(GYM_SAYINGS.some((saying) => line.includes(saying.line))).toBe(true);
  });

  it('an unpaired TV never draws from the library: its public board carries none', async () => {
    fetchMock = respondByUrl({ ok: true, board: publicBoard(), quotes: LIBRARY });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();
    const line = container.querySelector('.marquee-idle-line')?.textContent ?? '';
    expect(GYM_SAYINGS.some((saying) => line.includes(saying.line))).toBe(true);
    expect(line).not.toContain('Muhammad Ali');
  });
});

/* ------------------------------------------------------------- nothing to
   touch --------------------------------------------------------------- */

describe('it is a display, not an interface', () => {
  // On a PAIRED screen. The unpaired screen carries exactly one control, the
  // pair box, pinned above; once paired the only thing to touch is the TV's
  // sound switch (WO-N1-02, wallSound.test.tsx) -- nothing on the board itself.
  it('renders no control once paired except the TV sound switch', async () => {
    fetchMock = respondWith({
      ok: true,
      board: board({
        sessions: [{ key: 'c1', title: 'Youth Boxing', start_at: '2026-08-03T22:00:00.000Z', end_at: '2026-08-03T23:00:00.000Z', location: 'Floor', state: 'upcoming', on_floor: 3 }],
        on_floor: [{ key: 'k1', name: 'M.R.', visibility: 'initials' }],
        on_floor_total: 1,
        marquee: [{ key: 'k1-5', name: 'M.R.', visibility: 'initials', milestone: 5, crossed_on: '2026-08-02' }],
        notice: { message: 'Open mat Saturday.', author: 'Coach Dan', posted_at: '2026-08-01T12:00:00.000Z' },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<WallDisplay />);
    await settle();

    const sound = container.querySelector('[aria-label="TV sound"]');
    expect(sound).not.toBeNull();
    // The sound group holds the switch and the test bell and nothing else.
    const soundControls = Array.from(sound?.querySelectorAll('*') ?? []).filter((el) => el.matches('button, a, input, select, textarea, form, [role="button"], [tabindex]'));
    expect(soundControls.length).toBeGreaterThan(0);
    for (const el of soundControls) {
      expect(el.tagName).toBe('BUTTON');
      expect(['Sound off', 'Press for sound', 'Sound on', 'No audio', 'Test bell']).toContain(el.textContent);
    }
    sound?.remove();
    for (const selector of ['button', 'a', 'input', 'select', 'textarea', 'form', '[role="button"]', '[tabindex]']) {
      expect({ selector, found: container.querySelectorAll(selector).length }).toEqual({ selector, found: 0 });
    }
  });
});

describe('keepDailySaying (#1462)', () => {
  const A = { line: 'A', said_by: 'x', shown: ['anywhere' as const] };
  const B = { line: 'B', said_by: 'y', shown: ['anywhere' as const] };
  const C = { line: 'C', said_by: 'z', shown: ['anywhere' as const] };

  it('keeps the day\'s line while it is still live, whatever else changed', () => {
    const first = keepDailySaying(null, '2026-10-13', [A, B]);
    expect(keepDailySaying(first, '2026-10-13', [C, B, A, C])).toBe(first);
  });

  it('picks again when that line is switched off, or when the day changes', () => {
    const first = keepDailySaying(null, '2026-10-13', [A, B])!;
    const without = [A, B, C].filter((s) => s.line !== first.saying.line);
    expect(keepDailySaying(first, '2026-10-13', without)?.saying.line).not.toBe(first.saying.line);
    expect(keepDailySaying(first, '2026-10-14', [A, B])).toEqual({
      day: '2026-10-14',
      saying: sayings.pickSaying('anywhere', '2026-10-14', [A, B]),
    });
  });

  it('a speaker change is a different line, picked again', () => {
    const first = keepDailySaying(null, '2026-10-13', [A])!;
    expect(keepDailySaying(first, '2026-10-13', [{ ...A, said_by: 'someone else' }])?.saying.said_by).toBe('someone else');
  });
});
