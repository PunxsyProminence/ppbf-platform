/**
 * @jest-environment jsdom
 */

/**
 * CHALKBOARD-1 PR b: the class board on the coach home, pass or fail. Each case is a point of
 * Overwatch's GO on #2765 (and its correction to point 5), or a line of the PR's plan.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

import { BOARD_WORDS, buildClassBoard, type BoardClassInput } from '@/src/lib/coachBoardClasses';
import { STEP_WORDS, buildStepsBoard, type BoardPlan } from '@/src/lib/coachBoardSteps';
import CoachFloorFocus, { type CoachFloorFocusProps, type FocusAthlete, type RegisterMark, type ShownClass } from './CoachFloorFocus';
import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const PLAN: BoardPlan = {
  script_id: 's1',
  name: 'Week 1 Monday',
  authoring_state: 'published',
  blocks: [
    { block_id: 'b0', block_label: 'Warm-Up', start_offset_min: 0, end_offset_min: 5, contact_level: 'none', minutes_set: true },
    { block_id: 'b1', block_label: 'High guard', start_offset_min: 5, end_offset_min: 13, contact_level: 'light_technical', minutes_set: true, what_to_say: 'Hands up.' },
    { block_id: 'b2', block_label: 'Cool-Down', start_offset_min: 13, end_offset_min: 16, contact_level: 'none', minutes_set: true },
  ],
};

const SHOWN: ShownClass = {
  id: 'c1', title: 'Week 1 Monday', time: '5:30 PM - 6:15 PM',
  startAt: new Date(Date.now() + 12 * 60_000).toISOString(), href: '/coach/class?class=c1',
  capacity: 16, registeredCount: 3, registered: new Set(['reg_none', 'reg_absent', 'reg_here']),
};

/* One athlete per row of the table in GO point 1. */
const ATHLETES = [
  { id: 'plain', name: 'Pat Plain' },
  { id: 'reg_none', name: 'Rae Registered' },
  { id: 'reg_absent', name: 'Abe Absent' },
  { id: 'excused', name: 'Eve Excused' },
  { id: 'uncovered', name: 'Una Uncovered' },
  { id: 'reg_here', name: 'Hal Here' },
  { id: 'run_here', name: 'Ria Run' },
].map((a) => ({ ...a, readiness: 'UNKNOWN' as const }));
const MARKS = new Map<string, RegisterMark>([['reg_here', 'present'], ['reg_absent', 'absent'], ['excused', 'excused']]);
const COVERED = new Set(ATHLETES.map((a) => a.id).filter((id) => id !== 'uncovered'));

function props(over: Partial<CoachFloorFocusProps> = {}): CoachFloorFocusProps {
  return {
    athletes: ATHLETES,
    athletesState: 'loaded',
    onSelectAthlete: jest.fn(),
    readinessState: 'loaded',
    sessionState: 'loaded',
    sessionLive: false,
    everythingElseHref: '#coach-dashboard-details',
    register: { state: 'loaded', last: { marks: MARKS, covered: COVERED } },
    // Who is on the floor (PR b3): Here comes only from this read.
    floor: { state: 'loaded', last: [{ athlete_id: 'reg_here', full_name: 'Hal Here' }] },
    shownClass: SHOWN,
    stepsPlan: PLAN,
    stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: PLAN, mayBeOld: false }),
    ...over,
  };
}
const live = (over: Partial<CoachFloorFocusProps> = {}) => props({
  sessionLive: true,
  liveRead: { currentBlockId: 'b1', elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: false, openGym: false, planned: true },
  floor: { state: 'loaded', last: [{ athlete_id: 'reg_here', full_name: 'Hal Here' }, { athlete_id: 'run_here', full_name: 'Ria Run' }] },
  stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: PLAN, mayBeOld: false }),
  ...over,
});
const tag = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) });
const rack = () => screen.getByRole('region', { name: /^Who's here/ });

describe('1. the other side of a tag says what the register says', () => {
  it.each([
    ['Pat Plain', 'No mark yet', 'no mark, not registered for the class shown'],
    ['Rae Registered', 'Not here yet', 'no mark, registered for it'],
    ['Abe Absent', 'Absent', 'Absent'],
    ['Eve Excused', 'Excused', 'Excused'],
    ['Una Uncovered', 'Not your athlete', 'not covered'],
  ])('%s: "%s" (%s)', (name, word) => {
    render(<CoachFloorFocus {...props()} />);
    expect(tag(name)).toHaveAccessibleName(`${name}, ${word}`);
    expect(tag(name)).not.toHaveClass('cb-tag--here');
    expect(tag(name)).not.toHaveAttribute('aria-pressed');
  });

  it('a failed read keeps the last known side with "Last known"; Here and the count are the floor read\'s (PR b3)', () => {
    render(<CoachFloorFocus {...props({ register: { state: 'failed', last: { marks: MARKS, covered: COVERED } } })} />);
    expect(tag('Abe Absent')).toHaveAccessibleName('Abe Absent, Absent, Last known');
    expect(tag('Hal Here')).toHaveAccessibleName('Hal Here, Here');
    expect(tag('Hal Here')).toHaveClass('cb-tag--here');
    expect(rack()).toHaveAccessibleName("Who's here: 1 here");
  });

  it('a register never read: "Register unavailable", never "Not here yet"', () => {
    render(<CoachFloorFocus {...props({ register: { state: 'failed', last: null } })} />);
    for (const a of ATHLETES.filter((x) => x.id !== 'reg_here')) {
      expect(tag(a.name)).toHaveAccessibleName(`${a.name}, Register unavailable`);
      expect(tag(a.name)).not.toHaveTextContent('Not here yet');
    }
  });

  it('Here from the floor read (OD-2026-11-21-006 and OD-2026-11-25-002, by GET /api/pilot/on-the-floor)', () => {
    render(<CoachFloorFocus {...live()} />);
    expect(tag('Hal Here')).toHaveAccessibleName('Hal Here, Here');
    expect(tag('Ria Run')).toHaveAccessibleName('Ria Run, Here');
    expect(tag('Ria Run')).toHaveClass('cb-tag--here');
  });

  it('order: here first, then registered for the class shown, then the rest; the count is "N here", never of the roster', () => {
    render(<CoachFloorFocus {...live()} />);
    const names = within(rack()).getAllByRole('button').map((b) => b.getAttribute('aria-label')?.split(',')[0]);
    expect(names).toEqual(['Hal Here', 'Ria Run', 'Rae Registered', 'Abe Absent', 'Pat Plain', 'Eve Excused', 'Una Uncovered']);
    expect(rack()).toHaveAccessibleName("Who's here: 2 here");
    expect(rack().textContent).not.toMatch(/ of /);
  });

  it('a press on a tag goes to that athlete\'s row', () => {
    const onSelectAthlete = jest.fn();
    render(<CoachFloorFocus {...props({ onSelectAthlete })} />);
    fireEvent.click(tag('Abe Absent'));
    expect(onSelectAthlete).toHaveBeenCalledWith('reg_absent');
  });
});

describe('2. holds and restrictions', () => {
  it('the header\'s safety place says they are being checked until they are read, with the link', () => {
    render(<CoachFloorFocus {...props()} />);
    const safe = screen.getByRole('group', { name: 'Who must not spar or have contact' });
    expect(safe).toHaveTextContent('Checking training holds and medical restrictions… See Athlete safety.');
    expect(within(safe).getByRole('link', { name: 'See Athlete safety' })).toHaveAttribute('href', '/coach/athlete-safety');
  });
});

describe('3. the live run is read again every two minutes, with no second loop', () => {
  afterEach(() => jest.useRealTimers());
  it('reads the run on mount and every two minutes while in view, not while hidden', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') });
    let runReads = 0;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
      if (url.endsWith('/api/pilot/session-scripts/runs')) { runReads += 1; return json({ run: null }); }
      if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, account_id: 'me' });
      if (url.includes('/coach/attendance-today')) return json({ ok: true, covered: [], marks: [] });
      if (url.includes('/api/pilot/scheduler')) return json({ classes: [] });
      return json({ items: [], queue: [] });
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    await act(async () => {});
    expect(runReads).toBe(1);
    await act(async () => { await jest.advanceTimersByTimeAsync(2 * 60_000 + 100); });
    expect(runReads).toBe(2);
    const hidden = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000); });
    expect(runReads).toBe(2);
    hidden.mockRestore();
  });
});

describe('4. the plate says what the press does', () => {
  it('"Start or pick a session" until PR c', () => {
    render(<CoachFloorFocus {...props()} />);
    expect(screen.getByRole('button', { name: 'Start or pick a session' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start class' })).toBeNull();
  });
});

describe('5. readings: never on the tag; the floor panel\'s list on the board', () => {
  const six: Array<[Pick<FocusAthlete, 'readiness' | 'unvalidatedReading' | 'checkedInToday'>, string]> = [
    [{ readiness: 'GREEN' }, 'Green'], [{ readiness: 'YELLOW' }, 'Yellow'], [{ readiness: 'RED' }, 'Red'],
    [{ readiness: 'UNKNOWN' }, 'No reading'], [{ readiness: 'UNKNOWN', unvalidatedReading: true }, 'Not validated'],
    [{ readiness: 'UNKNOWN', checkedInToday: true }, 'Checked in'],
  ];
  const athletes = six.map(([r], i) => ({ id: `r${i}`, name: `Reader ${i}`, ...r }));

  it('no tag carries a reading, seen or spoken', () => {
    render(<CoachFloorFocus {...props({ athletes })} />);
    for (const button of within(rack()).getAllByRole('button')) {
      expect(`${button.getAttribute('aria-label')} ${button.textContent}`).not.toMatch(/readiness|Green|Yellow|Red\b|No reading|Not validated|Checked in/);
    }
  });

  it('the Readings dial opens the list: all six words, glyph and word, Inactive and Not your athlete; a name goes to its row; close returns to the dial', () => {
    const onSelectAthlete = jest.fn();
    render(<CoachFloorFocus {...props({ onSelectAthlete, athletes: [...athletes, { id: 'x', name: 'Ina Active', readiness: 'GREEN', isInactive: true, isMine: false }] })} />);
    const dial = screen.getByRole('button', { name: /^Readings: / });
    dial.focus();
    fireEvent.click(dial);
    const list = screen.getByRole('region', { name: 'Readings' });
    expect(screen.getByRole('heading', { name: 'Readings' })).toHaveFocus();
    six.forEach(([, word], i) => {
      const row = within(list).getByRole('button', { name: `Reader ${i}: readiness ${word}` });
      expect(row.querySelector('.coach-floor-focus__badge')?.textContent).toMatch(new RegExp(`^.${word}$`));
    });
    expect(within(list).getByRole('button', { name: /^Ina Active \(inactive\)/ }).textContent).toMatch(/Inactive.*Not your athlete/);
    fireEvent.click(within(list).getByRole('button', { name: 'Reader 2: readiness Red' }));
    expect(onSelectAthlete).toHaveBeenCalledWith('r2');
    fireEvent.click(within(list).getByRole('button', { name: 'Back to the plan' }));
    expect(screen.queryByRole('region', { name: 'Readings' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Readings: / })).toHaveFocus();
    expect(screen.getByRole('group', { name: "The workout's steps" })).toBeInTheDocument();
  });

  it('a failed read: the list says so and shows none of the six words as today\'s', () => {
    render(<CoachFloorFocus {...props({ athletes, readinessState: 'error' })} />);
    fireEvent.click(screen.getByRole('button', { name: "Today's readings" }));
    const list = screen.getByRole('region', { name: 'Readings' });
    expect(list).toHaveTextContent('Readiness not read');
    for (const [, word] of six) expect(within(list).queryByText(word)).toBeNull();
  });

  it('the list opens without the dial too (the phone hides the dials while a class runs)', () => {
    render(<CoachFloorFocus {...live()} />);
    fireEvent.click(screen.getByRole('button', { name: "Today's readings" }));
    expect(screen.getByRole('region', { name: 'Readings' })).toBeInTheDocument();
  });
});

describe('while a session runs', () => {
  it('the step it is on, as last read, one way back, no Start, and the clock is a reading with its time', () => {
    render(<CoachFloorFocus {...live()} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Week 1 Monday' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'High guard' })).toBeInTheDocument();
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
    expect(screen.getByText(/^Last read /)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to live delivery' })).toHaveAttribute('href', '/coach/class');
    expect(screen.queryByRole('button', { name: 'Start or pick a session' })).toBeNull();
    const clock = screen.getAllByRole('timer')[0];
    expect(clock.getAttribute('aria-label')).toMatch(/Plan time left 9:20 Read /);
    expect(clock.getAttribute('aria-label')).not.toMatch(/could not be read again/);
  });

  it('7. after a failed re-read: the last step stays, it says so, Start stays hidden, and Return to live delivery still works', () => {
    render(<CoachFloorFocus {...live({ liveRead: { currentBlockId: 'b1', elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: true, openGym: false, planned: true } })} />);
    expect(screen.getByRole('heading', { level: 3, name: 'High guard' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Whether a session is running could not be read.');
    expect(screen.queryByRole('button', { name: 'Start or pick a session' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Return to live delivery' })).toHaveAttribute('href', '/coach/class');
    expect(screen.getAllByRole('timer')[0].getAttribute('aria-label')).toMatch(/could not be read again/);
  });
});

describe('the clock waits for its reads (reviewers\' points 2 and 3)', () => {
  it('no clock while the session or the plan is still being read; a failed read says so; never "You set the time" for an unread plan', () => {
    const { rerender } = render(<CoachFloorFocus {...props({ sessionState: 'loading' })} />);
    expect(screen.queryAllByRole('timer')).toHaveLength(0);
    rerender(<CoachFloorFocus {...live({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loading' }) })} />);
    expect(screen.queryAllByRole('timer')).toHaveLength(0);
    expect(screen.queryByText(/You set the time/)).toBeNull();
    rerender(<CoachFloorFocus {...live({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'failed' }) })} />);
    expect(screen.getAllByRole('timer')[0].getAttribute('aria-label')).toMatch(/could not be/);
    expect(screen.queryByText(/You set the time/)).toBeNull();
  });

  it('no class and no session, both read: the clock says so', () => {
    render(<CoachFloorFocus {...props({ shownClass: null, stepsBoard: null, stepsPlan: null, classBoard: buildClassBoard({ state: 'loaded', classes: [], accountId: 'me', nowMs: Date.now(), titleOf: (c) => c.title }) })} />);
    expect(screen.getAllByRole('timer')[0].getAttribute('aria-label')).not.toMatch(/could not be/);
  });

  it('"No class" waits for the coach\'s own account read: until then whose classes are whose is not known', () => {
    const noClass = { shownClass: null, stepsBoard: null, stepsPlan: null, classBoard: buildClassBoard({ state: 'loaded', classes: [], accountId: '', nowMs: Date.now(), titleOf: (c) => c.title }) };
    const { rerender } = render(<CoachFloorFocus {...props({ ...noClass, accountRead: 'loading' })} />);
    expect(screen.queryAllByRole('timer')).toHaveLength(0);
    expect(screen.queryByRole('img', { name: 'Seats: No class.' })).toBeNull();
    rerender(<CoachFloorFocus {...props({ ...noClass, accountRead: 'failed' })} />);
    expect(screen.getAllByRole('timer')[0].getAttribute('aria-label')).toMatch(/could not be/);
    expect(screen.queryByRole('img', { name: 'Seats: No class.' })).toBeNull();
  });

  it('a session with no plan has no set time', () => {
    render(<CoachFloorFocus {...live({ stepsPlan: null, liveRead: { currentBlockId: null, elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: false, openGym: false, planned: false },
      stepsBoard: buildStepsBoard({ kind: 'live', scriptId: null, classTitle: SHOWN.title }, null) })} />);
    expect(screen.getAllByRole('timer')[0].getAttribute('aria-label')).not.toMatch(/could not be/);
  });
});

describe('the count and the readings list (reviewers\' points 1 and 5)', () => {
  it('no count while who is on the floor is still being read', () => {
    render(<CoachFloorFocus {...live({ floor: { state: 'loading', last: null } })} />);
    expect(rack()).not.toHaveAccessibleName(/\d here/);
  });

  it('a dial hidden while the list was open (a session started): focus goes to the other button', () => {
    render(<CoachFloorFocus {...props()} />);
    const dial = screen.getByRole('button', { name: /^Readings: / });
    fireEvent.click(dial);
    (dial as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => false;
    (screen.getByRole('button', { name: "Today's readings" }) as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => true;
    fireEvent.click(within(screen.getByRole('region', { name: 'Readings' })).getByRole('button', { name: 'Back to the plan' }));
    expect(screen.getByRole('button', { name: "Today's readings" })).toHaveFocus();
  });

  it('closing the list returns to the button that opened it', () => {
    render(<CoachFloorFocus {...props()} />);
    const more = screen.getByRole('button', { name: "Today's readings" });
    fireEvent.click(more);
    fireEvent.click(within(screen.getByRole('region', { name: 'Readings' })).getByRole('button', { name: 'Back to the plan' }));
    expect(more).toHaveFocus();
  });
});

describe('the dials', () => {
  it('open gym while a session runs: Seats says "No class", not "could not be read" (reviewers\' point 4)', () => {
    render(<CoachFloorFocus {...live({ shownClass: null, liveRead: { currentBlockId: 'b1', elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: false, openGym: true, planned: true } })} />);
    expect(screen.getByRole('img', { name: 'Seats: No class.' })).toBeInTheDocument();
  });


  it('Seats only from the read fields; no class read is never a number; no Here dial', () => {
    const { rerender } = render(<CoachFloorFocus {...props()} />);
    expect(screen.getByRole('img', { name: 'Seats: 3 of 16.' })).toBeInTheDocument();
    rerender(<CoachFloorFocus {...props({ shownClass: { ...SHOWN, capacity: null } })} />);
    expect(screen.getByRole('img', { name: 'Seats: could not be read.' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Here: /)).toBeNull();
  });
});

describe('the workspace hands the board the schedule\'s registrations and seats (GO point 1: "check the coach path")', () => {
  afterEach(() => jest.useRealTimers());
  it('a registered athlete with no mark is "Not here yet"; one not registered is "No mark yet"; Seats reads the class', async () => {
    wearTheOldLook();
    jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') });
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
      if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, account_id: 'me' });
      if (url.includes('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'a1', full_name: 'Rae Registered' }, { athlete_id: 'a2', full_name: 'Pat Plain' }] });
      if (url.includes('/coach/attendance-today')) return json({ ok: true, covered: ['a1', 'a2'], marks: [] });
      if (url.endsWith('/api/pilot/session-scripts/runs')) return json({ run: null });
      if (url.includes('/api/pilot/on-the-floor/classes')) return json({ ok: true, read_at: '2026-12-14T15:00:00.000Z', classes: [], rounds: [] });
      if (url.endsWith('/api/pilot/on-the-floor')) return json({ ok: true, day: '2026-12-14', athletes: [] });
      if (url.endsWith('/api/pilot/coach/safety-tags')) return json({ held: [], restricted: [], covered: ['a1', 'a2'] });
      if (url.includes('/api/pilot/scheduler')) {
        return json({
          classes: [{ class_id: 'c1', title: 'Week 1 Monday', start_at: '2026-12-14T16:00:00Z', end_at: '2026-12-14T17:00:00Z', location: 'Gym', status: 'open', coach_account_id: 'me', capacity: 12, registered_count: 1 }],
          registrations: [{ class_id: 'c1', athlete_id: 'a1', status: 'registered' }, { class_id: 'c1', athlete_id: 'a2', status: 'cancelled' }],
        });
      }
      return json({ items: [], queue: [] });
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    await act(async () => {});
    await act(async () => {});
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Not here yet');
    expect(tag('Pat Plain')).toHaveAccessibleName('Pat Plain, No mark yet');
    expect(screen.getByRole('img', { name: 'Seats: 1 of 12.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Week 1 Monday' })).toBeInTheDocument();
  });
});

/* Overwatch on #2765 at 5f0800e (08:39Z): its answer to the question, its five fixes and its three small points. */
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const klass = (id: string, from: number, to: number, coach = 'me'): BoardClassInput => ({
  class_id: id, title: `Class ${id}`, start_at: at(from), end_at: at(to), status: 'open', coach_account_id: coach,
});
const boardOf = (classes: BoardClassInput[], over: { mayBeOld?: boolean; state?: 'loaded' | 'error' } = {}) =>
  buildClassBoard({ state: over.state ?? 'loaded', classes, accountId: 'me', nowMs: Date.now(), titleOf: (c) => c.title, mayBeOld: over.mayBeOld });
const strip = () => document.querySelector('.cb-strip') as HTMLElement | null;
const tries = () => screen.queryAllByRole('button', { name: /^Try(ing)? again/ });

describe('the answer: an old or failed schedule is said by the strip and on "Not here yet"', () => {
  beforeEach(() => jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') }));
  afterEach(() => jest.useRealTimers());
  it('a failed re-read: the strip names today\'s classes, its Try again reads again, and "Not here yet" is last known', () => {
    const onRetryReads = jest.fn();
    render(<CoachFloorFocus {...props({ classBoard: boardOf([klass('c1', 12, 57)], { mayBeOld: true }), onRetryReads })} />);
    expect(strip()).toHaveTextContent("Today's classes could not be read.");
    expect(tag('Rae Registered')).toHaveAccessibleName('Rae Registered, Not here yet, Last known');
    // The register's own words stay as they are.
    expect(tag('Pat Plain')).toHaveAccessibleName('Pat Plain, No mark yet');
    expect(tag('Abe Absent')).toHaveAccessibleName('Abe Absent, Absent');
    // One button, the strip's; the list below keeps its sentence only.
    expect(tries()).toHaveLength(1);
    expect(screen.getByRole('group', { name: "Today's classes" })).toHaveTextContent(BOARD_WORDS.mayBeOld);
    fireEvent.click(within(strip()!).getByRole('button', { name: 'Try again' }));
    expect(onRetryReads).toHaveBeenCalledTimes(1);
  });

  it('a failed first read is named too; while the reads are out the button says so and is off', () => {
    render(<CoachFloorFocus {...props({ shownClass: null, classBoard: boardOf([], { state: 'error' }), readsRetrying: true, onRetryReads: jest.fn() })} />);
    expect(strip()).toHaveTextContent("Today's classes could not be read.");
    expect(within(strip()!).getByRole('button', { name: 'Trying again...' })).toBeDisabled();
  });

  it('a failed account read is named: "which classes are yours"', () => {
    render(<CoachFloorFocus {...props({ shownClass: null, accountRead: 'failed', onRetryReads: jest.fn() })} />);
    expect(strip()).toHaveTextContent('Which classes are yours could not be read.');
    expect(within(strip()!).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('fix 1: "No class today" only when the gym has none', () => {
  beforeEach(() => jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') }));
  afterEach(() => jest.useRealTimers());
  const clockSays = () => screen.getAllByRole('timer')[0].getAttribute('aria-label');
  // The table is read when the file loads, before the clock is pinned: it holds offsets, and the classes are built in the test body.
  type Row = [id: string, from: number, to: number, coach?: string];
  it.each([
    ['the gym has no class', [], /No class today/],
    ['the coach\'s class has ended', [['c1', -90, -30]], /No more classes today/],
    ['the coach\'s class has ended, another coach\'s is still to come', [['c1', -90, -30], ['c2', 30, 90, 'other']], /You have no more classes today/],
    ['only another coach\'s class, and it has ended', [['c2', -90, -30, 'other']], /No class is scheduled for you today/],
    ['only another coach\'s class, still to come', [['c2', 30, 90, 'other']], /No class for you today/],
  ] as [string, Row[], RegExp][])('%s', (_case, rows, said) => {
    const classes = rows.map(([id, from, to, coach]) => klass(id, from, to, coach));
    render(<CoachFloorFocus {...props({ shownClass: null, stepsBoard: null, stepsPlan: null, classBoard: boardOf(classes) })} />);
    expect(clockSays()).toMatch(said);
    if (classes.length > 0) expect(clockSays()).not.toMatch(/No class today/);
  });
});

const WITHDRAWN: BoardPlan = { ...PLAN, blocks: PLAN.blocks.map((b) => (b.block_id === 'b1' ? { ...b, drill_withdrawn: true } : b)) };

describe('fix 2: "Its drill was withdrawn." stands on the step\'s line, open or not', () => {
  it('said on the closed line', () => {
    render(<CoachFloorFocus {...props({ stepsPlan: WITHDRAWN, stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: WITHDRAWN, mayBeOld: false }) })} />);
    const line = screen.getByRole('button', { name: /High guard/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(line).toHaveTextContent(STEP_WORDS.drillWithdrawn);
  });
});

describe('fix 3: while a session runs, its notices stay', () => {
  it('a workout taken out of use, and the running step\'s withdrawn drill', () => {
    const retired = { ...WITHDRAWN, authoring_state: 'retired' as const };
    render(<CoachFloorFocus {...live({ stepsPlan: retired, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: retired, mayBeOld: false }) })} />);
    expect(screen.getByRole('heading', { level: 3, name: 'High guard' })).toBeInTheDocument();
    expect(screen.getByText(STEP_WORDS.retiredStillRuns)).toBeInTheDocument();
    // Above the running step, and on its line in the whole list under it.
    expect(screen.getByText(STEP_WORDS.drillWithdrawn, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /High guard/ })).toHaveTextContent(STEP_WORDS.drillWithdrawn);
  });

  it('the plan\'s own failed re-read: its old note and its Try again', () => {
    const onRetrySteps = jest.fn();
    render(<CoachFloorFocus {...live({ onRetrySteps, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: PLAN, mayBeOld: true }) })} />);
    expect(screen.getByText(STEP_WORDS.mayBeOld)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetrySteps).toHaveBeenCalledTimes(1);
  });
});

describe('fix 4: one failure, one Try again (the strip owns the session)', () => {
  it('after a failed re-read of the running session: one button, the strip\'s', () => {
    render(<CoachFloorFocus {...live({ onRetryReads: jest.fn(), onRetrySteps: jest.fn(), liveRead: { currentBlockId: 'b1', elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: true, openGym: false, planned: true } })} />);
    expect(tries()).toHaveLength(1);
    expect(strip()).toContainElement(tries()[0]);
  });

  it('before a class, a failed session re-read: said once and one button, not again in the steps', () => {
    const stepsBoard = buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan: PLAN, mayBeOld: false }, { sessionMayBeOld: true });
    render(<CoachFloorFocus {...props({ sessionState: 'error', stepsBoard, onRetryReads: jest.fn(), onRetrySteps: jest.fn() })} />);
    expect(tries()).toHaveLength(1);
    expect(screen.queryByText(STEP_WORDS.sessionMayBeOld)).toBeNull();
  });

  it('a first failed session read: the strip says it; the steps do not say it again', () => {
    const stepsBoard = buildStepsBoard({ kind: 'unknown' }, null);
    render(<CoachFloorFocus {...props({ sessionState: 'error', stepsBoard, onRetryReads: jest.fn(), onRetrySteps: jest.fn() })} />);
    expect(tries()).toHaveLength(1);
    expect(screen.queryByText(STEP_WORDS.sessionUnknown)).toBeNull();
    expect(strip()).toHaveTextContent('Whether a session is running could not be read.');
  });
});

describe('the small points', () => {
  it('the rack says it is still reading, not "Not read", until the floor read answers', () => {
    render(<CoachFloorFocus {...props({ floor: { state: 'loading', last: null } })} />);
    expect(rack()).toHaveAccessibleName("Who's here: still reading.");
  });

  it('the same press closes the list again', () => {
    render(<CoachFloorFocus {...props()} />);
    const more = screen.getByRole('button', { name: "Today's readings" });
    fireEvent.click(more);
    expect(screen.getByRole('region', { name: 'Readings' })).toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.queryByRole('region', { name: 'Readings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Readings: / }));
    fireEvent.click(screen.getByRole('button', { name: /^Readings: / }));
    expect(screen.queryByRole('region', { name: 'Readings' })).toBeNull();
  });
});

/* The fresh reviewer on this push (Overwatch: "anything main's floor panel says today that the board no longer says"). */
describe('what the floor panel said, still said', () => {
  beforeEach(() => jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') }));
  afterEach(() => jest.useRealTimers());
  it('while a session runs, the whole workout stays under the running step: its heading and every step', () => {
    render(<CoachFloorFocus {...live()} />);
    expect(screen.getByRole('heading', { level: 3, name: 'High guard' })).toBeInTheDocument();
    const group = screen.getByRole('group', { name: "The workout's steps" });
    expect(group).toHaveTextContent('Workout: Week 1 Monday for Week 1 Monday');
    for (const name of ['Warm-Up', 'High guard', 'Cool-Down']) expect(within(group).getByText(name, { exact: false })).toBeInTheDocument();
  });

  it('paused is said in words while the clock waits for the plan', () => {
    render(<CoachFloorFocus {...live({ sessionPaused: true, stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loading' }) })} />);
    expect(screen.queryAllByRole('timer')).toHaveLength(0);
    expect(screen.getByText('Class paused')).toBeInTheDocument();
  });

  it('the class shown keeps its line\'s words: its workout while the steps are not read, and Cancelled', () => {
    const cancelled = { ...klass('c1', 12, 57), status: 'cancelled' as const, plan_name: 'Week 1 Monday' };
    render(<CoachFloorFocus {...props({ classBoard: boardOf([cancelled]), stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'failed' }) })} />);
    expect(screen.getByRole('group', { name: "The workout's steps" })).toHaveTextContent('Workout: Week 1 Monday');
    expect(screen.getByText(BOARD_WORDS.cancelled)).toBeInTheDocument();
  });
});

/* Overwatch on #2765 at a0f67e5: the class's workout line must not contradict the line under it. */
describe('the class\'s own workout line: only before it, only while its steps cannot name it', () => {
  beforeEach(() => jest.useFakeTimers({ now: Date.parse('2026-12-14T15:00:00Z') }));
  afterEach(() => jest.useRealTimers());
  const withPlan = (plan: string | null) => boardOf([{ ...klass('c1', 12, 57), plan_name: plan }]);
  const group = () => screen.getByRole('group', { name: "The workout's steps" });

  it('a class whose steps failed still names its workout', () => {
    render(<CoachFloorFocus {...props({ classBoard: withPlan('Week 1 Monday'), stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'failed' }) })} />);
    expect(group()).toHaveTextContent('Workout: Week 1 Monday');
  });

  it('its workout taken out of use, the session started without it: no "Workout: …" above "This session has no workout."', () => {
    render(<CoachFloorFocus {...live({ classBoard: withPlan('Week 1 Monday'), stepsPlan: null,
      liveRead: { currentBlockId: null, elapsedSeconds: 400, readAt: '2026-12-14T22:42:00Z', mayBeOld: false, openGym: false, planned: false },
      stepsBoard: buildStepsBoard({ kind: 'live', scriptId: null, classTitle: SHOWN.title }, null) })} />);
    expect(group()).toHaveTextContent(STEP_WORDS.noWorkoutSession);
    expect(group()).not.toHaveTextContent('Workout: Week 1 Monday');
  });

  it('a session on the class running another plan, its steps failed: the class\'s plan is not named', () => {
    render(<CoachFloorFocus {...live({ classBoard: withPlan('Week 1 Monday'), stepsPlan: null,
      stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's9', classTitle: SHOWN.title }, { state: 'failed' }) })} />);
    expect(group()).not.toHaveTextContent('Workout: Week 1 Monday');
  });

  it('a class with no workout says so once', () => {
    render(<CoachFloorFocus {...props({ classBoard: withPlan(null), stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'class', scriptId: null, classTitle: SHOWN.title }, null) })} />);
    expect(group().textContent?.match(/No workout picked/g)).toHaveLength(1);
  });
});
