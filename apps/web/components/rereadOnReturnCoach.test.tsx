/**
 * @jest-environment jsdom
 */

// REREAD-1 PR b: the coach's screens show the other person's action when the screen comes back
// into view, and the floor screens (pain reports, no-show offer, safety escalations) within the
// two-minute timer, without a reload. Each case mounts the real component, changes what the mocked
// route answers, fires the return event or advances the timer, and expects the new answer on the
// same mounted component. The escalations, Athlete Safety and video publications cases live in
// their own pages' suites (coachWorkspaceHonesty, athlete-safety, video-publications).

import '@testing-library/jest-dom';
import { act, cleanup, render, screen } from '@testing-library/react';

import { COACH_TILES_REFRESH_MS } from './CoachLiveTiles';
import Chalkboard from './Chalkboard';
import RetestTrainingPanel from './RetestTrainingPanel';
import SessionNoShows from './SessionNoShows';
import { usePainReports } from './usePainReports';

const originalFetch = global.fetch;

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

const respond = (body: unknown, status = 200) => {
  const response = { ok: status < 400, status, json: async () => body, clone: () => response };
  return response as unknown as Response;
};

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function comeBack() {
  await advance(5000);
  setVisibility('visible');
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  setVisibility('visible');
});

describe('20B-F4: pain reports on the coach home (floor timer)', () => {
  let rows: unknown[];
  let reads: number;
  function Probe({ everyMs }: { readonly everyMs?: number }) {
    const read = usePainReports({ refreshMs: everyMs });
    return <p data-testid="count">{read.answered ? `${read.rowCount} reports` : 'not read'}</p>;
  }
  beforeEach(() => {
    rows = [];
    reads = 0;
    global.fetch = jest.fn(async () => {
      reads += 1;
      return respond({ ok: true, windowDays: 14, truncated: false, painReports: rows });
    }) as unknown as typeof fetch;
  });

  test('a new report appears after the two-minute timer, with no Refresh press', async () => {
    await act(async () => {
      render(<Probe everyMs={COACH_TILES_REFRESH_MS} />);
    });
    expect(screen.getByTestId('count').textContent).toBe('0 reports');
    rows = [{ pain_report_id: 'p1' }];
    await advance(COACH_TILES_REFRESH_MS);
    expect(screen.getByTestId('count').textContent).toBe('1 reports');
  });

  test('coming back into view reads too, and a hidden tab reads nothing, timer included', async () => {
    await act(async () => {
      render(<Probe everyMs={COACH_TILES_REFRESH_MS} />);
    });
    const afterFirst = reads;
    setVisibility('hidden');
    await advance(COACH_TILES_REFRESH_MS * 3);
    expect(reads).toBe(afterFirst);
    rows = [{ pain_report_id: 'p1' }, { pain_report_id: 'p2' }];
    await comeBack();
    expect(screen.getByTestId('count').textContent).toBe('2 reports');
  });

  test('without a timer it still reads on return, and never on its own', async () => {
    await act(async () => {
      render(<Probe />);
    });
    await advance(COACH_TILES_REFRESH_MS * 3);
    expect(reads).toBe(1);
    rows = [{ pain_report_id: 'p1' }];
    await comeBack();
    expect(screen.getByTestId('count').textContent).toBe('1 reports');
  });
});

describe('20D-F3: the retest panel', () => {
  const group = (testName: string, athleteId: string) => ({
    ok: true,
    athlete_id: athleteId,
    truncated: false,
    groups: [{
      protocol_id: 'ppbf-jump-cmj-height', test_name: testName, kind: 'jump', side: 'none', unit: 'cm', results: 2,
      pairs: [{
        earlier: { administered_on: '2026-10-01', value: 29, shuttle: null, method: null },
        later: { administered_on: '2026-10-10', value: 31, shuttle: null, method: null },
        difference: { kind: 'more', amount: 2 },
        between: null,
      }],
    }],
  });

  test('a new test saved on the page (a new revision) is read again and shown', async () => {
    let answer = group('Countermovement jump height', 'ath-1');
    global.fetch = jest.fn(async () => respond(answer)) as unknown as typeof fetch;
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<RetestTrainingPanel athleteId="ath-1" athleteName="Sam" revision={0} />);
    });
    expect(screen.getByText(/Countermovement jump height/)).toBeInTheDocument();
    answer = group('Broad jump distance', 'ath-1');
    await act(async () => {
      view!.rerender(<RetestTrainingPanel athleteId="ath-1" athleteName="Sam" revision={1} />);
    });
    expect(screen.getByText(/Broad jump distance/)).toBeInTheDocument();
    expect(screen.queryByText(/Countermovement jump height/)).toBeNull();
  });

  test('coming back into view reads again', async () => {
    let answer = group('Countermovement jump height', 'ath-1');
    global.fetch = jest.fn(async () => respond(answer)) as unknown as typeof fetch;
    await act(async () => {
      render(<RetestTrainingPanel athleteId="ath-1" athleteName="Sam" />);
    });
    answer = group('Broad jump distance', 'ath-1');
    await comeBack();
    expect(screen.getByText(/Broad jump distance/)).toBeInTheDocument();
  });

  test("a late answer for the athlete shown before is dropped, not drawn under the new athlete", async () => {
    const replies: Record<string, (value: unknown) => void> = {};
    global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve) => {
      const who = new URL(String(input), 'http://x').searchParams.get('athlete_id') ?? '';
      replies[who] = (body) => resolve(respond(body));
    })) as unknown as typeof fetch;
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<RetestTrainingPanel athleteId="ath-1" athleteName="Sam" />);
    });
    await act(async () => {
      view!.rerender(<RetestTrainingPanel athleteId="ath-2" athleteName="Alex" />);
    });
    await act(async () => {
      replies['ath-2'](group('Broad jump distance', 'ath-2'));
    });
    await act(async () => {
      replies['ath-1'](group('Countermovement jump height', 'ath-1'));
    });
    expect(screen.getByText(/Broad jump distance/)).toBeInTheDocument();
    expect(screen.queryByText(/Countermovement jump height/)).toBeNull();
  });
});

describe('20F-F5: the chalkboard', () => {
  const line = (message: string) => ({
    announcement_id: `ann-${message}`, message, author_name: 'Coach Jason', author_role: 'coach',
    created_at: '2026-08-01T12:00:00.000Z', placement: 'athlete_workspace', kind: 'motivation',
    active: true, starts_at: null, ends_at: null,
  });

  test('a line another board posted reaches this open board when the screen comes back', async () => {
    let announcements = [line('Gloves on at five.')];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const href = String(input);
      if (href.includes('/api/pilot/auth/session')) return respond({ authenticated: false });
      if (href.includes('/api/pilot/quotes')) return respond({ ok: true, quotes: [] });
      return respond({ ok: true, announcements });
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<Chalkboard placement="athlete_workspace" />);
    });
    expect(screen.getByText(/Gloves on at five\./)).toBeInTheDocument();
    announcements = [line('Water breaks every round.')];
    await comeBack();
    expect(screen.getByText(/Water breaks every round\./)).toBeInTheDocument();
    expect(screen.queryByText(/Gloves on at five\./)).toBeNull();
  });
});

describe('20K-F3: the no-show offer (floor timer)', () => {
  let noShows: string[];
  const klass = () => ({
    class_id: 'class-youth', title: 'Youth boxing', start_at: 's', end_at: 'e', status: 'open',
    no_shows: noShows.length, no_show_ids: noShows,
  });
  beforeEach(() => {
    noShows = ['ath-1', 'ath-2'];
    global.fetch = jest.fn(async () => respond({ run: {}, class: klass() })) as unknown as typeof fetch;
  });

  async function show() {
    await act(async () => {
      render(<SessionNoShows runId="run-1" classId="class-youth" presentCount={0} onRunNotLive={jest.fn()} />);
    });
  }

  test('an adult who checked themselves in leaves the offer within the two-minute timer', async () => {
    await show();
    expect(screen.getByRole('button', { name: 'Mark all 2 Absent' })).toBeInTheDocument();
    noShows = ['ath-2'];
    await advance(COACH_TILES_REFRESH_MS);
    expect(screen.queryByRole('button', { name: 'Mark all 2 Absent' })).toBeNull();
    expect(screen.getByRole('button', { name: /Absent/ })).toBeInTheDocument();
  });

  test('the same on coming back into view, and nothing is read while the tab is hidden', async () => {
    await show();
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    setVisibility('hidden');
    noShows = ['ath-2'];
    await advance(COACH_TILES_REFRESH_MS * 2);
    expect((global.fetch as jest.Mock).mock.calls.length).toBe(calls);
    expect(screen.getByRole('button', { name: 'Mark all 2 Absent' })).toBeInTheDocument();
    await comeBack();
    expect(screen.queryByRole('button', { name: 'Mark all 2 Absent' })).toBeNull();
  });

  test('the timed read is quiet: the list stays while it is out, and nothing is sent', async () => {
    await show();
    let release: (value: Response) => void = () => {};
    (global.fetch as jest.Mock).mockImplementation(() => new Promise<Response>((resolve) => { release = resolve; }));
    await advance(COACH_TILES_REFRESH_MS);
    expect(screen.getByRole('button', { name: 'Mark all 2 Absent' })).toBeInTheDocument();
    const methods = (global.fetch as jest.Mock).mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method ?? 'GET');
    expect(methods.every((method) => method === 'GET')).toBe(true);
    await act(async () => {
      release(respond({ run: {}, class: klass() }));
    });
  });
});
