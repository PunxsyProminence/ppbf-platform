/**
 * @jest-environment jsdom
 */

/**
 * CHALKBOARD-1 PR b3: who the board shows as Here. Overwatch's GO of 13:08Z on #2772, part 1.
 * OD-2026-11-25-002: a family's own check-in counts from its class's start, a staff mark from when
 * it is written; on a session tied to a class a later Absent or Excused takes the child off. The
 * gym's one answer for that is GET /api/pilot/on-the-floor (src/server/pilot/onTheFloor.ts), so
 * Here, its order and the count come only from that read; the other side of a tag stays with the
 * register and the schedule reply.
 */

import '@testing-library/jest-dom';
import { act, cleanup as cleanupRender, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

import CoachFloorFocus, { type CoachFloorFocusProps, type RegisterMark, type ShownClass } from './CoachFloorFocus';
import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

/* Noon in the gym (America/New_York, EST on this day); the class is at 5:30 PM. */
const NOON = Date.parse('2026-12-14T17:00:00Z');
const START = '2026-12-14T22:30:00Z';
const AFTER_START = Date.parse('2026-12-14T22:35:00Z');

const SHOWN: ShownClass = {
  id: 'c1', title: 'Evening Boxing', time: '5:30 PM - 6:30 PM', startAt: START, href: '/coach/class?class=c1',
  capacity: 12, registeredCount: 2, registered: new Set(['fam', 'reg']),
};
const ATHLETES = [
  { id: 'fam', name: 'Fay Family' },
  { id: 'reg', name: 'Rae Registered' },
  { id: 'log', name: 'Lou Logged' },
].map((a) => ({ ...a, readiness: 'UNKNOWN' as const }));
const COVERED = new Set(ATHLETES.map((a) => a.id));
const counted = (...ids: string[]) => ids.map((id) => ({ athlete_id: id, full_name: ATHLETES.find((a) => a.id === id)?.name ?? id }));

function props(marks: Array<[string, RegisterMark]>, over: Partial<CoachFloorFocusProps> = {}): CoachFloorFocusProps {
  return {
    athletes: ATHLETES,
    athletesState: 'loaded',
    onSelectAthlete: jest.fn(),
    readinessState: 'loaded',
    sessionState: 'loaded',
    sessionLive: false,
    everythingElseHref: '#coach-dashboard-details',
    register: { state: 'loaded', last: { marks: new Map(marks), covered: COVERED } },
    shownClass: SHOWN,
    ...over,
  };
}
/* Today's code takes the live session's here marks as a prop; the new board has none. Passing them
   shows the old rule failing these cases. */
const sessionMarked = (...ids: string[]) => ({ runHere: { state: 'loaded', ids: new Set(ids) } }) as unknown as Partial<CoachFloorFocusProps>;
const tag = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) });
const rack = () => screen.getByRole('region', { name: /^Who's here/ });
const strip = () => document.querySelector('.cb-strip') as HTMLElement | null;

afterEach(() => jest.useRealTimers());

describe('the ruling: a family check-in counts from its class\'s start (OD-2026-11-25-002)', () => {
  it('checked in at noon for a 5:30 PM class: not Here, not counted, "Checked in, class not started"; after the start and a new read: Here', () => {
    jest.useFakeTimers({ now: NOON });
    const before = props([['fam', 'present']], {
      floor: { state: 'loaded', last: [] },
      todayPresent: [{ athleteId: 'fam', startAt: START }],
    });
    const { rerender } = render(<CoachFloorFocus {...before} />);
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Checked in, class not started');
    expect(tag('Fay Family')).not.toHaveClass('cb-tag--here');
    expect(rack()).toHaveAccessibleName("Who's here: 0 here");

    act(() => { jest.setSystemTime(AFTER_START); });
    rerender(<CoachFloorFocus {...before} floor={{ state: 'loaded', last: counted('fam') }} />);
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Here');
    expect(tag('Fay Family')).toHaveClass('cb-tag--here');
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
  });

  it('a staff mark before class is Here (that is ruled): the floor read counts it', () => {
    jest.useFakeTimers({ now: NOON });
    render(<CoachFloorFocus {...props([['reg', 'present']], {
      floor: { state: 'loaded', last: counted('reg') },
      todayPresent: [{ athleteId: 'reg', startAt: START }],
    })} />);
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Here');
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
  });

  it('present from the activity log only (no mark on a class of the schedule reply): "Marked present today"', () => {
    jest.useFakeTimers({ now: NOON });
    render(<CoachFloorFocus {...props([['log', 'present']], { floor: { state: 'loaded', last: [] }, todayPresent: [] })} />);
    expect(tag('Lou Logged')).toHaveAccessibleName('Lou Logged, Marked present today');
    expect(rack()).toHaveAccessibleName("Who's here: 0 here");
  });

  it('a start time as the schedule sends it (Postgres text, which Safari\'s Date.parse does not read) still says "class not started"', () => {
    jest.useFakeTimers({ now: NOON });
    render(<CoachFloorFocus {...props([['fam', 'present']], {
      floor: { state: 'loaded', last: [] },
      todayPresent: [{ athleteId: 'fam', startAt: '2026-12-14 22:30:00+00' }],
    })} />);
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Checked in, class not started');
  });

  it('a present mark on a class already started, not yet on the floor read: "Marked present today", never "class not started"', () => {
    jest.useFakeTimers({ now: AFTER_START });
    render(<CoachFloorFocus {...props([['fam', 'present']], {
      floor: { state: 'loaded', last: [] },
      todayPresent: [{ athleteId: 'fam', startAt: START }],
    })} />);
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Marked present today');
  });

  /* The rule itself (a later Absent or Excused takes a session's mark off) is onTheFloor.ts's; the board's part is to
     take Here from that read alone, never from the session's own marks. */
  it.each(['absent', 'excused'] as const)('a session\'s here mark, then %s on the class, left off the floor read: the board follows the read, not Here, not counted', (later) => {
    render(<CoachFloorFocus {...props([['reg', later]], {
      sessionLive: true,
      liveRead: { currentBlockId: null, elapsedSeconds: 60, readAt: '2026-12-14T22:40:00Z', mayBeOld: false, openGym: false, planned: false },
      floor: { state: 'loaded', last: [] },
      shownClass: { ...SHOWN, marks: new Map([['reg', later]]) },
      ...sessionMarked('reg'),
    })} />);
    expect(tag('Rae Registered')).toHaveAccessibleName(`Rae Registered, ${later === 'absent' ? 'Absent' : 'Excused'}`);
    expect(tag('Rae Registered')).not.toHaveClass('cb-tag--here');
    expect(rack()).toHaveAccessibleName("Who's here: 0 here");
  });
});

describe('the count is the floor read\'s', () => {
  it('the register fails and the floor read is good: the count stands', () => {
    render(<CoachFloorFocus {...props([], {
      register: { state: 'failed', last: null },
      floor: { state: 'loaded', last: counted('reg') },
    })} />);
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Here');
  });

  it('the floor read fails after a good one: "Not read", each tag keeps its last good side with "Last known", and the strip names it', () => {
    render(<CoachFloorFocus {...props([['log', 'absent']], {
      floor: { state: 'failed', last: counted('reg') },
      onRetryReads: jest.fn(),
    })} />);
    expect(rack()).toHaveAccessibleName("Who's here: Not read");
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Here, Last known');
    expect(tag('Lou Logged')).toHaveAccessibleName('Lou Logged, Absent, Last known');
    expect(strip()).toHaveTextContent('Who is on the floor could not be read. Nobody is marked fine.');
  });

  it('the floor read never answers: nobody Here, nobody away, "Not read"', () => {
    render(<CoachFloorFocus {...props([['log', 'absent'], ['fam', 'present']], { floor: { state: 'failed', last: null } })} />);
    expect(rack()).toHaveAccessibleName("Who's here: Not read");
    for (const a of ATHLETES) {
      expect(tag(a.name)).toHaveAccessibleName(`${a.name}, Not read`);
      expect(tag(a.name)).not.toHaveClass('cb-tag--here');
    }
    expect(within(rack()).queryByText(/Absent|Not here yet|Checked in|Marked present/)).toBeNull();
  });

  it('the roster not read yet, or failed, with the floor read good: the read\'s names are drawn, never a count beside "No athletes are on the roster."', () => {
    for (const athletesState of ['loading', 'error'] as const) {
      const { unmount } = render(<CoachFloorFocus {...props([], { athletes: [], athletesState, floor: { state: 'loaded', last: [{ athlete_id: 'new', full_name: 'Zed Newcomer' }] } })} />);
      expect(rack()).toHaveAccessibleName("Who's here: 1 here");
      expect(within(rack()).getByRole('group', { name: 'Zed Newcomer, Here' })).toBeInTheDocument();
      expect(rack()).not.toHaveTextContent('No athletes are on the roster.');
      unmount();
      render(<CoachFloorFocus {...props([], { athletes: [], athletesState, floor: { state: 'loaded', last: [] } })} />);
      expect(rack()).toHaveTextContent('Nobody is counted on the floor right now.');
      expect(rack()).not.toHaveTextContent('No athletes are on the roster.');
      cleanupRender();
    }
  });

  it('still reading: the loading words, on the count and the tags', () => {
    render(<CoachFloorFocus {...props([['log', 'absent']], { floor: { state: 'loading', last: null } })} />);
    expect(rack()).toHaveAccessibleName("Who's here: still reading.");
    expect(tag('Lou Logged')).toHaveAccessibleName('Lou Logged, Still reading');
  });

  it('someone the read names who is not on this page\'s roster still gets a Here tag, with the read\'s name and no press', () => {
    render(<CoachFloorFocus {...props([], { floor: { state: 'loaded', last: [...counted('reg'), { athlete_id: 'new', full_name: 'Zed Newcomer' }] } })} />);
    const added = within(rack()).getByRole('group', { name: 'Zed Newcomer, Here' });
    expect(added).toHaveClass('cb-tag--here');
    expect(within(rack()).queryByRole('button', { name: /^Zed Newcomer/ })).toBeNull();
    // The name and nothing else (Overwatch's limits, 13:11Z): no reading, no mark, no press, no link.
    expect(within(added).queryByRole('link')).toBeNull();
    expect(added.querySelector('.coach-floor-focus__badge, a, button')).toBeNull();
    expect(added).not.toHaveTextContent(/Absent|Excused|Checked in|Marked present|Green|Yellow|Red|reading/);
    expect(rack()).toHaveAccessibleName("Who's here: 2 here");
  });
});

describe('Absent on the wrong class (point 8): the class shown keeps its own mark', () => {
  it('the day says Absent, the class shown has no mark of its own and the child is registered for it: "Not here yet"', () => {
    render(<CoachFloorFocus {...props([['reg', 'absent']], { floor: { state: 'loaded', last: [] }, shownClass: { ...SHOWN, marks: new Map() } })} />);
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Not here yet');
  });

  it('the class shown has a mark of its own: that mark, whatever the day says', () => {
    render(<CoachFloorFocus {...props([['reg', 'excused']], { floor: { state: 'loaded', last: [] }, shownClass: { ...SHOWN, marks: new Map([['reg', 'absent']]) } })} />);
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Absent');
  });

  it('the day says present (another class, or another record), the class shown says Absent: "Absent"', () => {
    render(<CoachFloorFocus {...props([['reg', 'present']], { floor: { state: 'loaded', last: [] }, shownClass: { ...SHOWN, marks: new Map([['reg', 'absent']]) } })} />);
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Absent');
  });

  it('not registered for the class shown: the day\'s mark stands', () => {
    render(<CoachFloorFocus {...props([['log', 'absent']], { floor: { state: 'loaded', last: [] }, shownClass: { ...SHOWN, marks: new Map() } })} />);
    expect(tag('Lou Logged')).toHaveAccessibleName('Lou Logged, Absent');
  });
});

describe('the Readings dial and the list (part 2)', () => {
  it('the note says "1 not validated", not "fresh check-ins, 1 not validated"', () => {
    render(<CoachFloorFocus {...props([], { athletes: [{ ...ATHLETES[0], unvalidatedReading: true }, ATHLETES[1]] })} />);
    const dialButton = screen.getByRole('button', { name: /^Readings: / });
    expect(dialButton).toHaveTextContent('1 not validated');
    expect(dialButton).not.toHaveTextContent(/fresh check-ins/);
    // The list under its heading keeps the whole sentence.
    fireEvent.click(dialButton);
    expect(within(screen.getByRole('region', { name: 'Readings' })).getByText('fresh check-ins, 1 not validated')).toBeInTheDocument();
  });

  it('a browser with no checkVisibility (older iPad Safari): the hidden button has no boxes, so focus lands on the dial', () => {
    render(<CoachFloorFocus {...props([])} />);
    const more = screen.getByRole('button', { name: "Today's readings" });
    const dialButton = screen.getByRole('button', { name: /^Readings: / });
    fireEvent.click(more);
    // jsdom has no checkVisibility; the dial has a box, the hidden button none.
    dialButton.getClientRects = () => [{}] as unknown as DOMRectList;
    fireEvent.click(within(screen.getByRole('region', { name: 'Readings' })).getByRole('button', { name: 'Back to the plan' }));
    expect(dialButton).toHaveFocus();
  });

  it('opened on a phone by the button, closed with the tablet turned (the button hidden): focus lands on the dial', () => {
    render(<CoachFloorFocus {...props([])} />);
    const more = screen.getByRole('button', { name: "Today's readings" });
    fireEvent.click(more);
    const dialButton = screen.getByRole('button', { name: /^Readings: / });
    (more as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => false;
    (dialButton as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => true;
    fireEvent.click(within(screen.getByRole('region', { name: 'Readings' })).getByRole('button', { name: 'Back to the plan' }));
    expect(dialButton).toHaveFocus();
  });
});

/* ---- The workspace: one floor read, held by CoachWorkspace, given to the board and the line. ---- */

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

function workspaceFetch(over: { floor?: () => Promise<Response> | Response; attendance?: Json; scheduler?: Json; roster?: Json } = {}) {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, account_id: 'me' });
    if (url.includes('/api/pilot/athletes/list')) {
      return json(over.roster ?? { items: [{ athlete_id: 'fam', full_name: 'Fay Family' }, { athlete_id: 'reg', full_name: 'Rae Registered' }] });
    }
    if (url.includes('/coach/attendance-today')) return json(over.attendance ?? { ok: true, covered: ['fam', 'reg'], marks: [] });
    if (url.endsWith('/api/pilot/session-scripts/runs')) return json({ run: null });
    if (url.includes('/api/pilot/scheduler')) return json(over.scheduler ?? { classes: [], registrations: [], attendance: [] });
    if (url.includes('/api/pilot/on-the-floor/classes')) return json({ ok: true, read_at: '2026-12-14T17:00:00.000Z', classes: [], rounds: [] });
    if (url.endsWith('/api/pilot/on-the-floor')) return over.floor ? over.floor() : json({ ok: true, day: '2026-12-14', athletes: [] });
    if (url.endsWith('/api/pilot/coach/safety-tags')) return json({ held: [], restricted: [], covered: ['fam', 'reg', 'new'] });
    return json({ items: [], queue: [] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await act(async () => {});
};
const reads = (fetchMock: jest.Mock, path: string) => fetchMock.mock.calls.filter(([input]) => String(input).endsWith(path)).length;
const lineText = () => screen.getByRole('region', { name: 'Who is on the floor' }).textContent ?? '';
const hereNames = () => Array.from(rack().querySelectorAll('.cb-tag--here')).map((el) => el.getAttribute('aria-label')?.split(',')[0]);

describe('the workspace holds one floor read for the board and the line', () => {
  it('the board\'s Here names and the line\'s names are the same set, including someone missing from the roster', async () => {
    wearTheOldLook();
    jest.useFakeTimers({ now: NOON });
    const fetchMock = workspaceFetch({
      floor: () => json({ ok: true, day: '2026-12-14', athletes: [{ athlete_id: 'reg', full_name: 'Rae Registered' }, { athlete_id: 'new', full_name: 'Zed Newcomer' }] }),
    });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(reads(fetchMock, '/api/pilot/on-the-floor')).toBe(1);
    expect(reads(fetchMock, '/api/pilot/on-the-floor/classes')).toBe(1);
    expect(lineText()).toContain('On the floor now: Rae Registered, Zed Newcomer');
    expect(hereNames().sort()).toEqual(['Rae Registered', 'Zed Newcomer']);
    expect(rack()).toHaveAccessibleName("Who's here: 2 here");
  });

  it('a family check-in at noon for a 5:30 PM class, through the schedule reply: "Checked in, class not started"; after the start and the two-minute read: Here', async () => {
    jest.useFakeTimers({ now: NOON });
    let floorAthletes: Json[] = [];
    const fetchMock = workspaceFetch({
      attendance: { ok: true, covered: ['fam', 'reg'], marks: [{ athlete_id: 'fam', status: 'present' }] },
      scheduler: {
        classes: [{ class_id: 'c1', title: 'Evening Boxing', start_at: START, end_at: '2026-12-14T23:30:00Z', location: 'Gym', status: 'open', coach_account_id: 'me', capacity: 12, registered_count: 1 }],
        registrations: [{ class_id: 'c1', athlete_id: 'fam', status: 'registered' }],
        attendance: [{ class_id: 'c1', athlete_id: 'fam', status: 'present' }],
      },
      floor: () => json({ ok: true, day: '2026-12-14', athletes: floorAthletes }),
    });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Checked in, class not started');
    expect(rack()).toHaveAccessibleName("Who's here: 0 here");

    floorAthletes = [{ athlete_id: 'fam', full_name: 'Fay Family' }];
    await act(async () => { jest.setSystemTime(AFTER_START); jest.advanceTimersByTime(120_000); });
    await settle();
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Here');
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
    // The two-minute read is of both, together: new names never stand beside old classes.
    expect(reads(fetchMock, '/api/pilot/on-the-floor')).toBe(2);
    expect(reads(fetchMock, '/api/pilot/on-the-floor/classes')).toBe(2);
  });

  it('a re-read that fails after a good one: each tag keeps its last good side, "Last known", and the count is "Not read"', async () => {
    jest.useFakeTimers({ now: NOON });
    let fail = false;
    workspaceFetch({ floor: () => (fail ? json({ ok: false }, 500) : json({ ok: true, day: '2026-12-14', athletes: [{ athlete_id: 'reg', full_name: 'Rae Registered' }] })) });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Here');
    fail = true;
    await act(async () => { jest.advanceTimersByTime(120_000); });
    await settle();
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Here, Last known');
    expect(rack()).toHaveAccessibleName("Who's here: Not read");
  });

  it('a present mark on a cancelled class is not "class not started": "Marked present today"', async () => {
    jest.useFakeTimers({ now: NOON });
    workspaceFetch({
      attendance: { ok: true, covered: ['fam', 'reg'], marks: [{ athlete_id: 'fam', status: 'present' }] },
      scheduler: {
        classes: [{ class_id: 'c1', title: 'Evening Boxing', start_at: START, end_at: '2026-12-14T23:30:00Z', location: 'Gym', status: 'cancelled', coach_account_id: 'me', capacity: 12, registered_count: 1 }],
        registrations: [{ class_id: 'c1', athlete_id: 'fam', status: 'registered' }],
        attendance: [{ class_id: 'c1', athlete_id: 'fam', status: 'present' }],
      },
    });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(tag('Fay Family')).toHaveAccessibleName('Fay Family, Marked present today');
  });

  it('an answer that cannot be taken apart is a failed read, and Try again is not left stuck', async () => {
    wearTheOldLook();
    jest.useFakeTimers({ now: NOON });
    const broken = { ok: true, get athletes(): never { throw new Error('unreadable'); } };
    workspaceFetch({ floor: () => json(broken) });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(strip()).toHaveTextContent('Who is on the floor could not be read.');
    expect(within(strip()!).getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(rack()).toHaveAccessibleName("Who's here: Not read");
  });

  it('an older answer landing late is dropped', async () => {
    wearTheOldLook();
    jest.useFakeTimers({ now: NOON });
    let release: (r: Response) => void = () => {};
    let call = 0;
    workspaceFetch({
      floor: () => {
        call += 1;
        if (call === 1) return new Promise<Response>((resolve) => { release = resolve; });
        return json({ ok: true, day: '2026-12-14', athletes: [{ athlete_id: 'reg', full_name: 'Rae Registered' }] });
      },
    });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    // A return to the page reads again; that answer lands first.
    await act(async () => { jest.advanceTimersByTime(1500); window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(hereNames()).toEqual(['Rae Registered']);
    await act(async () => { release(json({ ok: true, day: '2026-12-14', athletes: [] })); });
    await settle();
    expect(hereNames()).toEqual(['Rae Registered']);
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
  });

  it('the strip\'s Try again reads the floor and the classes line again, together', async () => {
    wearTheOldLook();
    jest.useFakeTimers({ now: NOON });
    let fail = true;
    const fetchMock = workspaceFetch({ floor: () => (fail ? json({ ok: false }, 500) : json({ ok: true, day: '2026-12-14', athletes: [] })) });
    await act(async () => { render(<CoachWorkspace />); });
    await settle();
    expect(strip()).toHaveTextContent('Who is on the floor could not be read.');
    expect(lineText()).toContain('Who is on the floor could not be checked.');
    fail = false;
    fireEvent.click(within(strip()!).getByRole('button', { name: 'Try again' }));
    await settle();
    expect(reads(fetchMock, '/api/pilot/on-the-floor')).toBe(2);
    expect(reads(fetchMock, '/api/pilot/on-the-floor/classes')).toBe(2);
    expect(rack()).toHaveAccessibleName("Who's here: 0 here");
    expect(lineText()).toContain('Nobody is counted on the floor right now.');
  });
});
