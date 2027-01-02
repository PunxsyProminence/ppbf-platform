/**
 * @jest-environment jsdom
 */

// THE COACH HOME'S BOARD IN THE NEW LOOK. While both looks live, its rules are
// written twice (useCoachHomeBoard.ts, CoachFloorFocus.tsx). So both are drawn here
// from the same props, state by state, and everything the old board says the new
// one must say too: a sentence dropped, or worked out another way, fails.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { BOARD_WORDS, type ClassBoardView } from '@/src/lib/coachBoardClasses';
import { STEP_WORDS, buildStepsBoard, type BoardPlan } from '@/src/lib/coachBoardSteps';
import CoachFloorFocus, { type CoachFloorFocusProps, type RegisterMark, type ShownClass } from './CoachFloorFocus';
import CoachHomeBoard from './CoachHomeBoard';
import type { NeedsYouCount } from './CoachNeedsYouStrip';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const NOW = Date.parse('2027-01-04T22:18:00Z');
beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => jest.useRealTimers());

const block = (id: string, label: string, from: number, to: number, more: object = {}) => ({
  block_id: id, block_label: label, start_offset_min: from, end_offset_min: to, contact_level: 'none', minutes_set: true, ...more,
});
const PLAN: BoardPlan = {
  script_id: 's1', name: 'Week 4 Monday', authoring_state: 'published',
  blocks: [
    block('b0', 'Warm-Up', 0, 5, { what_to_say: 'Breathe out.' }),
    block('b1', 'High guard', 5, 13, { contact_level: 'light_technical', drill_withdrawn: true, what_to_say: 'Hands up.', what_to_watch: 'Chin down' }),
    block('b2', 'Cool-Down', 13, 16),
  ],
};
const LOOSE: BoardPlan = { ...PLAN, blocks: [...PLAN.blocks.slice(0, 2), block('b3', 'Sparring', 13, 19, { minutes_set: false, contact_level: 'controlled_sparring' })] };
const SHOWN: ShownClass = {
  id: 'c1', title: 'Week 4 Monday', time: '5:30 PM - 6:15 PM', startAt: '2027-01-04T22:30:00Z', href: '/coach/class?class=c1',
  capacity: 16, registeredCount: 3, registered: new Set(['rae', 'abe', 'hal']), marks: new Map(),
};
const lines = (over: object = {}) => [{ id: 'c1', title: SHOWN.title, time: SHOWN.time, workout: 'Workout: Week 4 Monday', cancelled: false, scriptId: 's1', otherCoach: false, href: SHOWN.href, ...over }];
const OTHER = { id: 'c2', title: 'Teen Sparring', time: '6:30 PM - 7:30 PM', workout: BOARD_WORDS.noWorkout, cancelled: false, scriptId: null, otherCoach: true, href: null };
const DAY: ClassBoardView = { state: 'loaded', lines: [...lines(), OTHER], message: '', oldNote: '' };
const LONG = 'Maximiliana-Alexandrina Featherstonehaugh-Worthington';
const PEOPLE = [['pat', 'Pat Plain'], ['rae', 'Rae Registered'], ['abe', 'Abe Absent'], ['eve', 'Eve Excused'], ['una', 'Una Uncovered'], ['hal', 'Hal Here'], ['pia', 'Pia Present'], ['max', LONG]]
  .map(([id, name], i) => ({ id, name, readiness: (['UNKNOWN', 'GREEN', 'YELLOW', 'RED', 'UNKNOWN', 'GREEN', 'YELLOW', 'UNKNOWN'] as const)[i], checkedInToday: i === 4, unvalidatedReading: i === 0, isInactive: i === 3, isMine: i !== 2 }));
const REGISTER = { marks: new Map<string, RegisterMark>([['hal', 'present'], ['pia', 'present'], ['abe', 'absent'], ['eve', 'excused']]), covered: new Set(PEOPLE.map((one) => one.id).filter((id) => id !== 'una')) };
const FLOOR = [{ athlete_id: 'hal', full_name: 'Hal Here' }, { athlete_id: 'new', full_name: 'Nia New' }];
const steps = (kind: 'class' | 'live', plan = PLAN, mayBeOld = false) => buildStepsBoard({ kind, scriptId: 's1', classTitle: SHOWN.title }, { state: 'loaded', plan, mayBeOld });

const base = (over: Partial<CoachFloorFocusProps> = {}): CoachFloorFocusProps => ({
  athletes: PEOPLE, athletesState: 'loaded', onSelectAthlete: jest.fn(), readinessState: 'loaded', sessionState: 'loaded', sessionLive: false,
  everythingElseHref: '#coach-dashboard-details', classBoard: DAY, stepsBoard: steps('class'), stepsPlan: PLAN, shownClass: SHOWN,
  register: { state: 'loaded', last: REGISTER }, floor: { state: 'loaded', last: FLOOR }, todayPresent: [{ athleteId: 'pia', startAt: SHOWN.startAt }],
  onRetrySteps: jest.fn(), onRetryReads: jest.fn(), day: { ended: null, next: null, left: true }, ...over,
});
const READ = { currentBlockId: 'b1', elapsedSeconds: 400, readAt: '2027-01-04T22:16:00Z', mayBeOld: false, openGym: false, planned: true };
const live = (over: Partial<CoachFloorFocusProps> = {}, read: Partial<typeof READ> = {}) => base({ sessionLive: true, liveRead: { ...READ, ...read }, stepsBoard: steps('live'), ...over });
const noClass = (message: string, day: CoachFloorFocusProps['day'], over: Partial<CoachFloorFocusProps> = {}) =>
  base({ classBoard: { state: 'loaded', lines: [], message, oldNote: '' }, shownClass: null, stepsBoard: null, stepsPlan: null, day, ...over });
const NEXT = { ...lines()[0], startTime: '5:30 PM', day: 'Wednesday Jan 6' };
const FAILED = { state: 'failed' as const, last: null };

const STATES: Record<string, () => CoachFloorFocusProps> = {
  'a class soon': () => base(),
  'a class over an hour out': () => base({ shownClass: { ...SHOWN, startAt: '2027-01-05T01:00:00Z' } }),
  'a class that should have started': () => base({ shownClass: { ...SHOWN, startAt: '2027-01-04T22:10:00Z' } }),
  'seats not read, no class link': () => base({ shownClass: { ...SHOWN, capacity: null, href: null } }),
  'a cancelled class shown': () => base({ classBoard: { ...DAY, lines: lines({ cancelled: true, href: null }) } }),
  "another coach's class shown": () => base({ classBoard: { ...DAY, lines: lines({ otherCoach: true }) } }),
  'a step with no set minutes': () => base({ stepsBoard: steps('class', LOOSE), stepsPlan: LOOSE }),
  'steps loading': () => base({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'loading' }) }),
  'steps failed': () => base({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'class', scriptId: 's1', classTitle: SHOWN.title }, { state: 'failed' }) }),
  'steps old': () => base({ stepsBoard: steps('class', PLAN, true) }),
  'steps being read again': () => base({ stepsBoard: steps('class', PLAN, true), stepsReading: true }),
  'no workout picked': () => base({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'class', scriptId: null, classTitle: SHOWN.title }, null) }),
  'a retired workout': () => base({ stepsPlan: null, stepsBoard: steps('class', { ...PLAN, authoring_state: 'retired' }) }),
  'the session unknown, so no steps': () => base({ sessionState: 'error', stepsPlan: null, shownClass: null, stepsBoard: buildStepsBoard({ kind: 'unknown' }, null) }),
  'a class running': () => live(),
  'a class running over its plan': () => live({}, { elapsedSeconds: 1000 }),
  'a class running on its last step, on a retired plan': () => live({ stepsBoard: steps('live', { ...PLAN, authoring_state: 'retired' }) }, { currentBlockId: 'b2' }),
  'a class running, next step not timed': () => live({ stepsBoard: steps('live', LOOSE), stepsPlan: LOOSE }),
  'a class paused': () => live({ sessionPaused: true }),
  'a class paused, its steps still loading': () => live({ sessionPaused: true, stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: null }, { state: 'loading' }) }),
  'a class running, its steps failed': () => live({ stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: 's1', classTitle: null }, { state: 'failed' }) }),
  'a class running, the last read failed': () => live({}, { mayBeOld: true }),
  'open gym running': () => live({ shownClass: null, stepsPlan: null, stepsBoard: buildStepsBoard({ kind: 'live', scriptId: null, classTitle: null }, null) }, { openGym: true, planned: false, currentBlockId: null as unknown as string }),
  'an unlisted class running': () => live({ shownClass: null }),
  'no class today': () => noClass(BOARD_WORDS.none, { ended: null, next: NEXT, left: false }, { saying: { line: 'Work first.', by: 'The gym' } }),
  'no class for this coach': () => noClass('', { ended: null, next: null, left: false }, { classBoard: { state: 'loaded', lines: [OTHER], message: '', oldNote: '' } }),
  'after the last class': () => noClass(BOARD_WORDS.over, { ended: lines()[0], next: NEXT, left: false }),
  'nothing read yet': () => base({ athletes: [], athletesState: 'loading', readinessState: 'loading', sessionState: 'loading', classBoard: { state: 'loading', lines: [], message: BOARD_WORDS.loading, oldNote: '' }, shownClass: null, stepsBoard: null, stepsPlan: null, day: null, accountRead: 'loading', register: { state: 'loading', last: null }, floor: { state: 'loading', last: null } }),
  'every read failed': () => base({ athletes: [], athletesState: 'error', athletesError: 'Failed to load athletes', readinessState: 'error', sessionState: 'error', classBoard: { state: 'error', lines: [], message: BOARD_WORDS.failed, oldNote: '' }, shownClass: null, stepsBoard: null, stepsPlan: null, day: null, accountRead: 'failed', register: FAILED, floor: FAILED }),
  'the register never read': () => base({ register: FAILED }),
  'the register still being read': () => base({ register: { state: 'loading', last: null } }),
  'the register old': () => base({ register: { state: 'failed', last: REGISTER } }),
  'the floor never read': () => base({ floor: FAILED }),
  'the floor still being read': () => base({ floor: { state: 'loading', last: null } }),
  'the floor old': () => base({ floor: { state: 'failed', last: FLOOR } }),
  'the schedule old': () => base({ classBoard: { ...DAY, oldNote: BOARD_WORDS.mayBeOld } }),
  'readiness failed': () => base({ readinessState: 'error' }),
  'reading again': () => base({ readinessState: 'error', readsRetrying: true }),
  'nobody here': () => base({ floor: { state: 'loaded', last: [] } }),
  'nobody on the roster': () => base({ athletes: [], floor: { state: 'loaded', last: [] } }),
  'the roster not read, names on the floor': () => base({ athletes: [], athletesState: 'loading' }),
};

const COUNTS: NeedsYouCount[] = [
  { key: 'escalations', label: 'Safety escalations', state: 'loaded', count: 1, href: '#a', safety: true, inPager: true },
  { key: 'pain', label: 'Pain reports', state: 'loaded', count: 2, href: '#b', safety: true, inPager: true },
  { key: 'cards', label: 'Cards to verify', state: 'loaded', count: 1, href: '/coach/cards', safety: false, inPager: false },
];
const room = (floor: CoachFloorFocusProps, counts = COUNTS) => <CoachHomeBoard floor={floor} counts={counts} />;

/** Everything a board says: its sentences, what its controls are called and where they go, its tags and its clock. */
function says(box: HTMLElement) {
  const names = (list: Iterable<Element>) => [...list].map((one) => one.getAttribute('aria-label') ?? one.textContent?.trim() ?? '');
  const tags = names(box.querySelectorAll('.cb-tag, .tag'));
  const clock = names(box.querySelectorAll('.cb-watch, .clock'));
  const links = [...box.querySelectorAll('a')].map((one) => `${one.textContent} -> ${one.getAttribute('href')}`);
  const buttons = [...box.querySelectorAll('button')].filter((one) => !one.matches('.cb-tag, .tag, .door, .cb-dial, .cb-home__more')).map((one) => `${one.textContent}${one.disabled ? ' (off)' : ''}`);
  const live = [...box.querySelectorAll('[role=alert], [role=status]')].map((one) => `${one.getAttribute('role')}: ${one.querySelector('span')?.textContent ?? one.textContent}`);
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.cb-tag, .tag, .cb-watchbox, .cb-watchbar, .clock, .cb-dials, .cb-home__more, .cb-rack__h, button').forEach((one) => one.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const sentences: string[] = [];
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.trim(); if (text) sentences.push(text); }
  return { tags, clock, links, buttons, live, sentences, all: (copy.textContent ?? '').replace(/\s+/g, ' '), title: box.querySelector('h2')?.textContent };
}

describe.each(Object.entries(STATES))('%s', (_state, props) => {
  it('says all the old board says, and offers all it offers', () => {
    const floor = props();
    const old = render(<CoachFloorFocus {...floor} />);
    const before = says(old.container);
    const seats = screen.queryByRole('group', { name: /^Seats/ }) ?? old.container.querySelector('[aria-label^="Seats"]');
    const seatWords = seats?.getAttribute('aria-label') ?? '';
    const hereWords = old.container.querySelector('.cb-rack')?.getAttribute('aria-label') ?? '';
    old.unmount();
    const { container } = render(room(floor));
    const after = says(container);
    expect(after.title).toBe(before.title);
    expect(after.tags).toEqual(before.tags);
    expect(after.clock).toEqual(before.clock);
    for (const link of before.links) expect(after.links).toContain(link);
    for (const button of before.buttons) expect(after.buttons).toContain(button);
    for (const said of before.live) expect(after.live).toContain(said);
    for (const sentence of before.sentences) expect(after.all).toContain(sentence.replace(/\s+/g, ' '));
    const count = hereWords.replace(/^Who's here: /, '').replace(/\.$/, '');
    expect(screen.getByRole('heading', { name: /^Who's here/ })).toHaveTextContent(`Who's here: ${count === 'still reading' ? '…' : count}`);
    // The old seats dial speaks a sentence and shows a word; the slate has the word.
    const seatWord = seatWords.replace(/\.$/, '').replace('could not be read', 'Not read').replace('still reading', '…');
    if (/Seats: /.test(after.all)) expect(after.all).toContain(seatWord || 'no seats dial');
    else expect(seatWords).not.toMatch(/\d/);
  });

  it('opens the readings in the old words', () => {
    const floor = props();
    const old = render(<CoachFloorFocus {...floor} />);
    fireEvent.click(old.container.querySelector('.cb-home__more') as HTMLElement);
    const list = (heading: HTMLElement) => {
      const box = heading.closest('section') as HTMLElement;
      return { words: within(box).queryAllByRole('paragraph').map((one) => one.textContent), rows: within(box).getAllByRole('button').map((one) => {
        // What is on the row, and what it is called: "Not your athlete" is only in the first. The old board draws initials too.
        const seen = one.cloneNode(true) as HTMLElement;
        seen.querySelectorAll('.coach-floor-focus__medal').forEach((medal) => medal.remove());
        return [one.getAttribute('aria-label'), seen.textContent];
      }) };
    };
    const before = list(screen.getByRole('heading', { name: 'Readings' }));
    old.unmount();
    render(room(floor));
    fireEvent.click(screen.getByRole('button', { name: /^How they feel/ }));
    const after = list(screen.getByRole('heading', { name: 'Readings' }));
    // The old board keeps the count on its dial; here it stands over the list.
    expect(after.words[0]?.endsWith(before.words[0] ?? 'nothing')).toBe(true);
    expect({ ...after, words: after.words.slice(1) }).toEqual({ ...before, words: before.words.slice(1) });
  });
});

describe('the tags', () => {
  it('a press goes to that athlete; a name the roster does not hold has no press', () => {
    const floor = base();
    render(room(floor));
    fireEvent.click(screen.getByRole('button', { name: `${LONG}, No mark yet` }));
    expect(floor.onSelectAthlete).toHaveBeenCalledWith('max');
    expect(screen.queryByRole('button', { name: /^Nia New/ })).toBeNull();
    expect(screen.getByRole('group', { name: 'Nia New, Here' })).toBeInTheDocument();
  });

  it('says who is here and nothing about holds, and the note over the tags says where holds are', () => {
    const { container } = render(room(base()));
    expect(screen.getByRole('button', { name: 'Hal Here, Here' })).toBeInTheDocument();
    expect(container.querySelectorAll('.tag .badge')).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'Who must not spar or have contact' })).toHaveTextContent('Holds and restrictions are not on this board yet. See Athlete safety.');
  });
});

describe('the doors', () => {
  const needs = (counts: NeedsYouCount[]) => {
    const { container, unmount } = render(room(base(), counts));
    const door = container.querySelector('a[href="#coach-needs-you-heading"]') as HTMLElement;
    const said = { words: door.querySelector('small')?.textContent, n: door.querySelector('em')?.textContent ?? null };
    unmount();
    return said;
  };
  const but = (key: string, over: Partial<NeedsYouCount>) => COUNTS.map((one) => (one.key === key ? { ...one, ...over } : one));
  const none = COUNTS.map((one) => ({ ...one, count: 0 }));

  it('go where they say, and who needs the coach comes before everything else on the board', () => {
    const { container } = render(room(base()));
    const doors = within(screen.getByRole('navigation', { name: 'On the floor' }));
    expect(doors.getAllByRole('link').map((one) => one.getAttribute('href'))).toEqual(['/coach/floor-groups', '/coach/test-day']);
    expect(doors.getByRole('button')).toHaveAccessibleName('How they feel 7 of 8 fresh check-ins, 1 not validated');
    expect(container.querySelector('a, button, h2, h3')).toHaveAttribute('href', '#coach-needs-you-heading');
  });

  it('a door never counts readings that were not read', () => {
    render(room(base({ readinessState: 'error' })));
    expect(screen.getByRole('button', { name: /^How they feel/ })).toHaveAccessibleName('How they feel Readiness not read');
  });

  it('a list that was not read is named, and never taken for nothing', () => {
    expect(needs(COUNTS)).toEqual({ words: '4 waiting on you. A safety report is among them.', n: '4' });
    expect(needs(none)).toEqual({ words: 'Nothing waiting on you.', n: null });
    expect(needs(but('pain', { state: 'error', count: 0 }))).toEqual({ words: '2+ waiting on you. A safety report is among them. Not checked: Pain reports.', n: '2+' });
    expect(needs(none.map((one) => ({ ...one, state: 'error' })))).toEqual({ words: 'Not checked: Safety escalations, Pain reports, Cards to verify.', n: '?' });
    expect(needs(none.map((one) => ({ ...one, state: 'loading' })))).toEqual({ words: 'Still checking.', n: null });
    expect(needs(but('pain', { state: 'error', kept: true }))).toEqual({ words: '4+ waiting on you. A safety report is among them. Not checked: Pain reports.', n: '4+' });
    expect(needs(but('pain', { floor: true })).n).toBe('4+');
    expect(needs(but('pain', { state: 'loading', count: 0 }))).toEqual({ words: '2+ waiting on you. A safety report is among them.', n: '2+' });
  });

  it('the readings open on the slate with focus, and close back to their door', () => {
    const floor = base();
    render(room(floor));
    const door = screen.getByRole('button', { name: /^How they feel/ });
    fireEvent.click(door);
    expect(door).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', { name: 'Readings' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Eve Excused (inactive): readiness Red' }));
    expect(floor.onSelectAthlete).toHaveBeenCalledWith('eve');
    fireEvent.click(screen.getByRole('button', { name: 'Back to the plan' }));
    expect(door).toHaveFocus();
    expect(screen.queryByRole('heading', { name: 'Readings' })).toBeNull();
  });
});

it('the clock counts down by itself before a class', () => {
  render(room(base()));
  expect(screen.getByRole('timer')).toHaveAccessibleName('The clock. Starts in 12 minutes');
  act(() => { jest.advanceTimersByTime(3 * 60_000); });
  expect(screen.getByRole('timer')).toHaveAccessibleName('The clock. Starts in 9 minutes');
});

it('the clock lights one lamp: amber before class and while paused, green while it runs, red over time', () => {
  const lit = (floor: CoachFloorFocusProps) => {
    const { container, unmount } = render(room(floor));
    const on = [...container.querySelectorAll('.lamps > i')].map((one) => one.hasAttribute('data-lit'));
    unmount();
    return on;
  };
  expect(lit(base())).toEqual([false, true, false]);
  expect(lit(live())).toEqual([false, false, true]);
  expect(lit(live({ sessionPaused: true }))).toEqual([false, true, false]);
  expect(lit(live({}, { elapsedSeconds: 1000 }))).toEqual([true, false, false]);
});

it('before the clock is known its box stands unlit and says nothing, so the plate under it does not move', () => {
  const { container } = render(room(STATES['nothing read yet']()));
  expect(screen.queryByRole('timer')).toBeNull();
  expect(container.querySelector('.waiting')).toHaveAttribute('aria-hidden', 'true');
  expect(container.querySelector('.waiting')).toHaveTextContent('');
  expect(container.querySelector('.waiting [data-lit]')).toBeNull();
});

it('a step opens the plan\'s own note, one at a time', () => {
  render(room(base()));
  fireEvent.click(screen.getByRole('button', { name: /Warm-Up/ }));
  expect(screen.getByText('Breathe out.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Cool-Down/ }));
  expect(screen.getByText(STEP_WORDS.noNote)).toBeInTheDocument();
  expect(screen.queryByText('Breathe out.')).toBeNull();
});

it('both Try agains read again', () => {
  const floor = base({ stepsBoard: steps('class', PLAN, true), readinessState: 'error' });
  render(room(floor));
  const [reads, plan] = screen.getAllByRole('button', { name: 'Try again' });
  fireEvent.click(reads);
  expect(floor.onRetryReads).toHaveBeenCalledTimes(1);
  expect(floor.onRetrySteps).not.toHaveBeenCalled();
  fireEvent.click(plan);
  expect(floor.onRetrySteps).toHaveBeenCalledTimes(1);
});

/* START: each answer the server can give, pressed on the old plate and on the new one. */
describe('the plate', () => {
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
  type Server = (url: string, init?: RequestInit) => Response;
  const runs = (post: Server): Server => (url, init) => {
    if (init?.method === 'POST') return post(url, init);
    if (url.includes('classes=today')) return json({ classes: [] });
    return url.endsWith('/runs') ? json({ run: null }) : json({ scripts: [] });
  };
  const ANSWERS: Record<string, Server> = {
    'plans to pick from': () => json({ scripts: [{}] }),
    'the plans unreadable': () => json({}, 500),
    'a plain start': runs(() => json({ run: { run_id: 'r1' } }, 201)),
    'one already live': (url, init) => (init?.method === 'POST' ? json({ error: 'SESSION_RUN_ALREADY_LIVE' }, 409) : url.includes('classes=today') ? json({ classes: [] }) : url.endsWith('/runs') ? json({ run: { run_id: 'r9' } }) : json({ scripts: [] })),
    'a refusal': runs(() => json({ error: 'CLASS_HELD', message: 'Another live session runs this class.' }, 409)),
    'no clear answer': runs(() => json({}, 502)),
  };
  async function press(answers: Server, draw: (floor: CoachFloorFocusProps) => React.ReactElement) {
    const asked: string[] = [];
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/good-nights')) return json({ days: [] }); // the tape on the wall, which the old board never had
      asked.push(`${init?.method ?? 'GET'} ${String(url)} ${String(init?.body ?? '')}`);
      return answers(String(url), init);
    }) as unknown as typeof fetch;
    const went: string[] = [];
    const { container, unmount } = render(draw(base({ onGoToSessions: () => went.push('sessions'), onGoToClass: (restored) => went.push(`class ${restored}`) })));
    const plate = screen.getByRole('button', { name: 'Start or pick a session' });
    // Two taps before the first is drawn: one start.
    await act(async () => { plate.click(); plate.click(); await jest.advanceTimersByTimeAsync(100); });
    const alert = container.querySelector('.cb-shelf__go [role=alert], .go > [role=alert]')?.textContent ?? '';
    const result = { asked, went, alert, plate: plate.textContent, off: (plate as HTMLButtonElement).disabled };
    unmount();
    return result;
  }

  it.each(Object.entries(ANSWERS))('%s: asks, goes and says what the old plate does', async (_name, answers) => {
    const before = await press(answers, (floor) => <CoachFloorFocus {...floor} />);
    const after = await press(answers, (floor) => room(floor));
    expect(before.asked.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
    expect(after.went.length + after.alert.length).toBeGreaterThan(0);
  });
});

it('hangs a strip of tape for each good night, its date alone, and no wall for them where there are none', async () => {
  const draw = async (days: string[]) => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ days }) })) as unknown as typeof fetch;
    const { unmount } = render(room(base()));
    await act(async () => {});
    return unmount;
  };
  const unmount = await draw(['2027-01-02', '2026-12-29']);
  expect(within(screen.getByRole('region', { name: 'Good nights' })).getAllByRole('listitem').map((one) => one.textContent)).toEqual(['Jan 2', 'Dec 29']);
  unmount();
  await draw([]);
  expect(screen.queryByText('Good nights')).toBeNull();
});

it.each([
  ['fails', async () => ({ ok: false, status: 500, json: async () => ({ error: 'x' }) })],
  ['cannot be reached', async () => { throw new Error('offline'); }],
  ['is slow, and has not answered', () => new Promise(() => {})],
])('is the same floor as with no good nights when that read %s: no strip, and no error', async (_name, answer) => {
  const draw = async (fetched: () => Promise<unknown>) => {
    global.fetch = jest.fn(fetched) as unknown as typeof fetch;
    const { container, unmount } = render(room(base()));
    await act(async () => { await jest.advanceTimersByTimeAsync(100); });
    const drawn = container.innerHTML.replace(/_r_\w+_/g, '');
    unmount();
    return drawn;
  };
  const none = await draw(async () => ({ ok: true, status: 200, json: async () => ({ days: [] }) }));
  expect(none.length).toBeGreaterThan(1000);
  expect(await draw(answer)).toBe(none);
});
