/**
 * @jest-environment jsdom
 */

/**
 * BOARDCLASS-1 PR a: today's class on the coach board. The rules (src/lib/coachBoardClasses.ts)
 * on their own, then the board as the coach workspace draws it from its one schedule read.
 */

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { BOARD_WORDS, buildClassBoard, nextBoardMoment, type BoardClassInput } from '@/src/lib/coachBoardClasses';
import { boardSaying } from './class-board/saying';
import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

// The midnight cases run hours of fake time through the whole workspace, near Jest's 5 s default.
jest.setTimeout(20000);

// 2026-12-14 10:00 at the gym (EST, UTC-5).
const NOW = Date.parse('2026-12-14T15:00:00Z');
const ME = 'acct_me';
const cls = (id: string, startUtc: string, endUtc: string, extra: Partial<BoardClassInput> = {}): BoardClassInput => ({
  class_id: id,
  title: `Class ${id}`,
  start_at: `2026-12-14T${startUtc}:00Z`,
  end_at: `2026-12-14T${endUtc}:00Z`,
  status: 'open',
  plan_name: null,
  coach_account_id: ME,
  ...extra,
});
const board = (classes: BoardClassInput[], over: Partial<Parameters<typeof buildClassBoard>[0]> = {}) =>
  buildClassBoard({ state: 'loaded', classes, accountId: ME, nowMs: NOW, titleOf: (item) => item.title, ...over });

describe('which classes the board lists', () => {
  it('lists this coach\'s classes that have not ended, with the plan name or "No workout picked", linked', () => {
    const view = board([
      cls('ended', '13:00', '14:00'),
      cls('b', '16:00', '17:00', { plan_name: 'Week 1 Monday' }),
      cls('a', '15:00', '16:00'),
    ]);
    expect(view.lines.map((line) => line.id)).toEqual(['a', 'b']);
    expect(view.lines[0].workout).toBe(BOARD_WORDS.noWorkout);
    expect(view.lines[1].workout).toBe('Workout: Week 1 Monday');
    expect(view.lines[1].href).toBe('/coach/class?class=b');
    expect(view.message).toBe('');
  });

  it('lists another coach\'s class after this coach\'s, marked, with no link; cover and scheduler count as mine', () => {
    const view = board([
      cls('other', '15:30', '16:30', { coach_account_id: 'acct_x' }),
      cls('cover', '18:00', '19:00', { coach_account_id: 'acct_x', covering_coach_account_id: ME }),
      cls('sched', '19:00', '20:00', { coach_account_id: 'acct_x', scheduled_by_account_id: ME }),
    ]);
    expect(view.lines.map((line) => [line.id, line.otherCoach, line.href !== null])).toEqual([
      ['cover', false, true],
      ['sched', false, true],
      ['other', true, false],
    ]);
  });

  it('only other coaches\' classes: they are listed as theirs and the board says none for you if all ended', () => {
    const live = board([cls('other', '15:30', '16:30', { coach_account_id: 'acct_x' })]);
    expect(live.lines).toHaveLength(1);
    expect(live.message).toBe('');
    const ended = board([cls('other', '12:00', '13:00', { coach_account_id: 'acct_x' })]);
    expect(ended.lines).toHaveLength(0);
    expect(ended.message).toBe(BOARD_WORDS.noneForYou);
  });

  it('with no account id known, lists every class unmarked and guesses nothing', () => {
    const view = board([cls('o', '15:30', '16:30', { coach_account_id: 'acct_x' })], { accountId: '' });
    expect(view.lines[0].otherCoach).toBe(false);
  });

  it('says none only when the gym has none; says over when every one of this coach\'s ends has passed, cancelled included', () => {
    expect(board([]).message).toBe(BOARD_WORDS.none);
    expect(board([cls('y', '13:00', '14:00'), cls('z', '12:00', '13:00', { status: 'cancelled' })]).message).toBe(BOARD_WORDS.over);
  });

  it('says "You have no more classes today." when another coach\'s class is still listed', () => {
    const view = board([cls('mine', '13:00', '14:00'), cls('other', '16:00', '17:00', { coach_account_id: 'acct_x' })]);
    expect(view.message).toBe(BOARD_WORDS.overYours);
    expect(view.lines.map((line) => line.id)).toEqual(['other']);
  });

  it('lists a cancelled class whose time has not passed, as Cancelled with no link; with the coach\'s held class over, the day is over', () => {
    const view = board([cls('c', '16:00', '17:00', { status: 'cancelled' }), cls('e', '13:00', '14:00')]);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0]).toMatchObject({ cancelled: true, href: null });
    // CHALKBOARD-1 PR b2, Overwatch change 2: a cancelled class is not one left to run.
    expect(view.message).toBe(BOARD_WORDS.over);
  });

  it('says nothing is over while only a cancelled class is listed and none has ended', () => {
    expect(board([cls('c', '16:00', '17:00', { status: 'cancelled' })]).message).toBe('');
  });

  it('does not show yesterday\'s class as today\'s', () => {
    const yesterday = cls('old', '16:00', '17:00', { start_at: '2026-12-13T16:00:00Z', end_at: '2026-12-13T17:00:00Z' });
    expect(board([yesterday]).message).toBe(BOARD_WORDS.none);
  });

  it('says loading and failed in their own words and never "none"', () => {
    expect(board([], { state: 'loading' }).message).toBe(BOARD_WORDS.loading);
    expect(board([], { state: 'error' }).message).toBe(BOARD_WORDS.failed);
  });

  it('picks the next class end, else midnight at the gym', () => {
    const next = nextBoardMoment([cls('a', '15:00', '16:00'), cls('b', '17:00', '18:00')], NOW);
    expect(next).toEqual({ at: Date.parse('2026-12-14T16:00:00Z') + 1000, midnight: false });
    const night = nextBoardMoment([cls('e', '13:00', '14:00')], NOW);
    expect(night).toEqual({ at: Date.parse('2026-12-15T05:00:00Z') + 1000, midnight: true });
  });
});

// Several, so a pick that is not held still would show.
const QUOTES = ['Hard work beats talent.', 'Keep your hands up.', 'Stay first.', 'Breathe and move.', 'Finish the round.', 'Show up again.', 'Feet first.']
  .map((quote_text, i) => ({ quote_text, speaker: `Boxer ${i + 1}`, shown: ['anywhere'] }));

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

describe('the board in the coach workspace', () => {
  let schedule: Array<(url: string) => Promise<Response>>;
  let scheduleCalls: number;
  let scheduleUrls: string[];
  let accountFails: boolean;
  let accountPending: Promise<Response> | null;
  let runsReply: (() => Promise<Response>) | null;
  let quotesReply: () => Promise<Response>;
  let quotesCalls: number;
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    scheduleCalls = 0;
    scheduleUrls = [];
    accountFails = false;
    accountPending = null;
    runsReply = null;
    quotesCalls = 0;
    quotesReply = async () => jsonResponse({ ok: true, quotes: QUOTES });
    schedule = [];
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/scheduler')) {
        const next = schedule[Math.min(scheduleCalls, schedule.length - 1)];
        scheduleCalls += 1;
        scheduleUrls.push(url);
        return next(url);
      }
      if (url.includes('/api/pilot/auth/session')) {
        if (accountPending) return accountPending;
        return accountFails ? jsonResponse({}, false) : jsonResponse({ authenticated: true, account_id: ME });
      }
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [] });
      if (url.includes('/api/pilot/session-scripts/runs')) return runsReply ? runsReply() : jsonResponse({ run: null });
      if (url.includes('/api/pilot/quotes')) {
        quotesCalls += 1;
        return quotesReply();
      }
      if (url.includes('/coach/attendance-today')) return jsonResponse({ ok: true, day: '2026-12-14', covered: [], marks: [] });
      if (url.includes('/coach/pain-reports')) return jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
      if (url.includes('/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
      if (url.includes('/coach/barrier-reports')) return jsonResponse({ ok: true, barrierReports: [], truncated: false });
      if (url.includes('/coach/cards')) return jsonResponse({ items: [], workouts: [] });
      if (url.includes('/api/pilot/escalations')) return jsonResponse({ ok: true, escalations: [] });
      if (url.includes('/coach/credentials')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
      if (url.includes('/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
      if (url.includes('/readiness-board')) return jsonResponse({ items: [] });
      // Who is on the floor (CHALKBOARD-1 PR b3): a healthy read with nobody counted.
      if (url.includes('/api/pilot/on-the-floor/classes')) return jsonResponse({ ok: true, read_at: '2026-12-14T15:00:00.000Z', classes: [], rounds: [] });
      if (url.endsWith('/api/pilot/on-the-floor')) return jsonResponse({ ok: true, day: '2026-12-14', athletes: [] });
      return jsonResponse({ items: [], queue: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => jest.useRealTimers());

  const mount = async () => {
    await act(async () => {
      render(<CoachWorkspace />);
    });
    await act(async () => {});
  };
  // The floor: the class shown on the board (CHALKBOARD-1 PR b), and the rest of today's list under it.
  const board_ = () => screen.getByRole('region', { name: 'The floor' });

  it('draws today\'s class from the one read, and after its end shows it as over (redrawn by the timeout, not by a read)', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00', { plan_name: 'Plan A' })] })];
    await mount();
    expect(board_()).toHaveTextContent('Class a');
    // The workout is said once, by the steps group (its own read), not again under the title.
    expect(scheduleCalls).toBe(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(61 * 60 * 1000);
    });
    expect(board_()).toHaveTextContent(BOARD_WORDS.over);
    // CHALKBOARD-1 PR b2: the class whose time is over stays named, with no way into it.
    expect(screen.getByRole('heading', { level: 2, name: 'Class a' })).toBeInTheDocument();
    expect(board_()).toHaveTextContent(BOARD_WORDS.timeOver);
    expect(screen.queryByRole('link', { name: /Open class screen: Class a/ })).not.toBeInTheDocument();
  });

  /* CHALKBOARD-1 PR b2: after class and no class, as the workspace draws them from its own reads. */
  it('with the session read still out, or failed with no earlier answer: neither view, and no quotes read', async () => {
    // Only an ended class: with the session read answered, this is the after view.
    schedule = [async () => jsonResponse({ classes: [cls('e', '13:00', '14:00')] })];
    runsReply = () => new Promise<Response>(() => {});
    await mount();
    expect(board_()).not.toHaveTextContent(BOARD_WORDS.timeOver);
    expect(board_()).not.toHaveTextContent('No class today');
    cleanup();
    runsReply = async () => jsonResponse({}, false);
    await mount();
    expect(board_()).not.toHaveTextContent(BOARD_WORDS.timeOver);
    expect(board_()).not.toHaveTextContent('No class today');
    expect(quotesCalls).toBe(0);
  });

  it('after the last class: "Its time is over." and no quotes read; the saying is only for a day with no class', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('e', '13:00', '14:00', { plan_name: 'Plan E' })] })];
    await mount();
    expect(board_()).toHaveTextContent(BOARD_WORDS.timeOver);
    expect(board_()).toHaveTextContent('Workout: Plan E');
    expect(quotesCalls).toBe(0);
  });

  it('a day with no class: the quotes library is read once, and the saying holds still on a re-draw', async () => {
    schedule = [async () => jsonResponse({ classes: [] })];
    await mount();
    expect(quotesCalls).toBe(1);
    const picked = boardSaying(QUOTES, 'coach-home-2026-12-14');
    expect(board_()).toHaveTextContent(picked!.line);
    expect(board_()).toHaveTextContent(`— ${picked!.by}`);
    expect(screen.getByRole('heading', { level: 3, name: 'No class today' })).toBeInTheDocument();
    // A re-draw (the two-minute re-read and its clock) keeps the same line and reads the library no more.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3 * 60 * 1000);
    });
    expect(board_()).toHaveTextContent(picked!.line);
    expect(quotesCalls).toBe(1);
  });

  it('the quotes library is not read while another tab is open, and is read once on coming back to the board', async () => {
    let answer: (response: Response) => void = () => {};
    schedule = [() => new Promise<Response>((resolve) => { answer = resolve; })];
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
    await act(async () => {
      answer(jsonResponse({ classes: [] }));
    });
    await act(async () => {});
    expect(quotesCalls).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await act(async () => {});
    expect(quotesCalls).toBe(1);
    expect(screen.getByRole('heading', { level: 3, name: 'No class today' })).toBeInTheDocument();
  });

  it('a day with no class and a failed quotes read: one of the gym\'s own sayings, never a made-up one', async () => {
    quotesReply = async () => jsonResponse({}, false);
    schedule = [async () => jsonResponse({ classes: [] })];
    await mount();
    const own = boardSaying(null, 'coach-home-2026-12-14');
    expect(own).not.toBeNull();
    expect(board_()).toHaveTextContent(own!.line);
    expect(board_()).not.toHaveTextContent('—');
  });

  it('after midnight at the gym, yesterday\'s class is gone and the schedule is read again', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00')] })];
    await mount();
    // Each timeout is set after a redraw, so each step is its own act: the class end, then midnight.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(61 * 60 * 1000);
    });
    expect(board_()).toHaveTextContent(BOARD_WORDS.over);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(14 * 60 * 60 * 1000);
    });
    expect(board_()).toHaveTextContent(BOARD_WORDS.none);
    expect(scheduleCalls).toBeGreaterThanOrEqual(2);
  });

  it('asks from the gym day before today, and after gym midnight from the day before the new one (SCHEDWIN-1)', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00')] })];
    await mount();
    expect(scheduleUrls).toHaveLength(1);
    expect(scheduleUrls[0]).toMatch(/\/api\/pilot\/scheduler\?from=2026-12-13$/);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(61 * 60 * 1000);
    });
    // 15:00Z is 10:00 at the gym; the clock ends at 06:01Z on the 15th, past midnight there (05:00Z).
    await act(async () => {
      await jest.advanceTimersByTimeAsync(14 * 60 * 60 * 1000);
    });
    expect(scheduleUrls.at(-1)).toMatch(/\/api\/pilot\/scheduler\?from=2026-12-14$/);
    expect(scheduleUrls.every((url) => /\?from=2026-12-1[34]$/.test(url))).toBe(true);
  });

  it('a live session tied to a class that ended before gym midnight keeps its title and seats after the midnight re-read', async () => {
    wearTheOldLook();
    // 23:50 at the gym on 14 Dec; the class ran 22:00-23:30 and its session is still live.
    jest.setSystemTime(Date.parse('2026-12-15T04:50:00Z'));
    const late = {
      ...cls('late', '15:00', '16:00'),
      start_at: '2026-12-15T03:00:00Z',
      end_at: '2026-12-15T04:30:00Z',
      capacity: 12,
      registered_count: 3,
    } as BoardClassInput;
    // As the server answers a from= read: only classes that end after that gym day began.
    schedule = [async (url) => {
      const from = /from=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1];
      const dayStart: Record<string, number> = { '2026-12-13': Date.parse('2026-12-13T05:00:00Z'), '2026-12-14': Date.parse('2026-12-14T05:00:00Z'), '2026-12-15': Date.parse('2026-12-15T05:00:00Z') };
      const after = from ? dayStart[from] : -Infinity;
      return jsonResponse({ classes: [late].filter((item) => Date.parse(item.end_at) > after) });
    }];
    runsReply = async () => jsonResponse({
      run: { run_id: 'r1', script_id: null, script_version: null, started_at: '2026-12-15T03:00:00Z', elapsed_seconds: 6600, is_paused: false, athletes_present: null, delivered_on: '2026-12-14', show_on_wall: false, class_id: 'late' },
    });
    await mount();
    expect(screen.getByRole('heading', { level: 2, name: 'Class late' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Seats: 3 of 12.' })).toBeInTheDocument();
    // Past midnight at the gym (05:00Z): the board's own timer reads again.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(11 * 60 * 1000);
    });
    expect(scheduleUrls.at(-1)).toMatch(/\?from=2026-12-14$/);
    expect(screen.getByRole('heading', { level: 2, name: 'Class late' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Seats: 3 of 12.' })).toBeInTheDocument();
  });

  it('reads again every ten minutes while in view, and not while hidden', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '20:00')] })];
    await mount();
    expect(scheduleCalls).toBe(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000 + 100); });
    expect(scheduleCalls).toBe(2);
    const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { await jest.advanceTimersByTimeAsync(30 * 60_000); });
    expect(scheduleCalls).toBe(2);
    hidden.mockRestore();
  });

  it('a class cancelled between two reads loses its link', async () => {
    schedule = [
      async () => jsonResponse({ classes: [cls('a', '15:00', '20:00')] }),
      async () => jsonResponse({ classes: [cls('a', '15:00', '20:00', { status: 'cancelled' })] }),
    ];
    await mount();
    expect(board_().querySelector('a[href="/coach/class?class=a"]')).not.toBeNull();
    await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000 + 100); });
    expect(board_()).toHaveTextContent(BOARD_WORDS.cancelled);
    expect(board_().querySelector('a[href^="/coach/class?class="]')).toBeNull();
  });

  it('after a failed read past midnight the list below does not show yesterday\'s class as today\'s, and says it may be old', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00', { title: 'Yesterday Class' })] }), async () => jsonResponse({}, false)];
    await mount();
    expect(screen.getAllByText('Yesterday Class')).toHaveLength(2); // the board and the list below
    await act(async () => { await jest.advanceTimersByTimeAsync(61 * 60 * 1000); });
    await act(async () => { await jest.advanceTimersByTimeAsync(14 * 60 * 60 * 1000); });
    await act(async () => {});
    expect(screen.queryByText('Yesterday Class')).toBeNull();
    expect(screen.getAllByText(BOARD_WORDS.mayBeOld).length).toBeGreaterThanOrEqual(2);
  });

  it('a failed first read says it could not be loaded, never "no class"', async () => {
    schedule = [async () => jsonResponse({}, false)];
    await mount();
    expect(board_()).toHaveTextContent(BOARD_WORDS.failed);
    expect(board_()).not.toHaveTextContent(BOARD_WORDS.none);
  });

  it('Try again on a failed read reads again, is off while it runs, and shows the class when it answers', async () => {
    let release: (response: Response) => void = () => {};
    schedule = [
      async () => jsonResponse({}, false),
      () => new Promise<Response>((resolve) => { release = resolve; }),
    ];
    await mount();
    const retry = screen.getByRole('button', { name: 'Try again' });
    await act(async () => { fireEvent.click(retry); });
    expect(screen.getByRole('button', { name: 'Trying again...' })).toBeDisabled();
    await act(async () => { release(jsonResponse({ classes: [cls('a', '15:00', '16:00')] })); });
    expect(board_()).toHaveTextContent('Class a');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('a failed account read is named in the strip, and its Try again reads the account again (CHALKBOARD-1 PR b)', async () => {
    wearTheOldLook();
    accountFails = true;
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00')] })];
    await mount();
    const strip = () => document.querySelector('.cb-strip') as HTMLElement;
    expect(strip()).toHaveTextContent('Which classes are yours could not be read.');
    expect(screen.queryByRole('heading', { level: 2, name: 'Class a' })).toBeNull();
    // While the read is out the strip stays, its button saying so (Overwatch at a0f67e5, point 2).
    let release: (response: Response) => void = () => {};
    accountPending = new Promise<Response>((resolve) => { release = resolve; });
    await act(async () => { fireEvent.click(within(strip()).getByRole('button', { name: 'Try again' })); });
    expect(strip()).toHaveTextContent('Which classes are yours could not be read.');
    expect(within(strip()).getByRole('button', { name: 'Trying again...' })).toBeDisabled();
    await act(async () => { release(jsonResponse({ authenticated: true, account_id: ME })); });
    await act(async () => {});
    expect(screen.getByRole('heading', { level: 2, name: 'Class a' })).toBeInTheDocument();
    expect(document.querySelector('.cb-strip')).toBeNull();
  });

  it('Try again also sits beside "may be out of date" and the list stays', async () => {
    schedule = [async () => jsonResponse({ classes: [cls('a', '15:00', '16:00')] }), async () => jsonResponse({}, false)];
    await mount();
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(board_()).toHaveTextContent('Class a');
  });

  it('coming back to the front reads again; a failed re-read keeps the list and says it may be old', async () => {
    schedule = [
      async () => jsonResponse({ classes: [cls('a', '15:00', '16:00')] }),
      async () => jsonResponse({}, false),
    ];
    await mount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1500); document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {});
    expect(scheduleCalls).toBe(2);
    expect(board_()).toHaveTextContent('Class a');
    expect(board_()).toHaveTextContent(BOARD_WORDS.mayBeOld);
  });

  it('an older read that answers last does not replace a newer one', async () => {
    let releaseSlow: (response: Response) => void = () => {};
    schedule = [
      async () => jsonResponse({ classes: [cls('first', '15:00', '16:00')] }),
      () => new Promise<Response>((resolve) => { releaseSlow = resolve; }),
      async () => jsonResponse({ classes: [cls('newest', '15:00', '16:00')] }),
    ];
    await mount();
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => {});
    expect(board_()).toHaveTextContent('Class newest');
    await act(async () => {
      releaseSlow(jsonResponse({ classes: [cls('stale', '15:00', '16:00')] }));
    });
    expect(board_()).toHaveTextContent('Class newest');
    expect(board_()).not.toHaveTextContent('Class stale');
  });
});
