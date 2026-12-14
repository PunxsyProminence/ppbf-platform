/**
 * @jest-environment jsdom
 */

/**
 * CHALKBOARD-1 PR b2: the board after the coach's last class and on a day with no class. Each case is
 * a line of the plan (docs/current/CHALKBOARD1_PLAN_B2.md) or of Overwatch's GO on #2772.
 */

import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import React from 'react';

import {
  BOARD_WORDS,
  boardDayView,
  buildBoardDay,
  buildClassBoard,
  classesToday,
  nextClassWords,
  type BoardClassInput,
} from '@/src/lib/coachBoardClasses';
import CoachFloorFocus, { type CoachFloorFocusProps } from './CoachFloorFocus';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// 2026-12-14 7:00 PM at the gym (EST, UTC-5), a Monday.
const NOW = Date.parse('2026-12-15T00:00:00Z');
const ME = 'acct_me';
const cls = (id: string, startUtc: string, endUtc: string, extra: Partial<BoardClassInput> = {}): BoardClassInput => ({
  class_id: id,
  title: `Class ${id}`,
  start_at: startUtc,
  end_at: endUtc,
  status: 'open',
  plan_name: null,
  coach_account_id: ME,
  ...extra,
});
// 5:00-6:00 PM today, over at 7:00 PM.
const ENDED = cls('ended', '2026-12-14T22:00:00Z', '2026-12-14T23:00:00Z', { title: 'Week 1 Monday', plan_name: 'Week 1 Monday' });
// 5:30 PM on Wednesday.
const WEDNESDAY = cls('wed', '2026-12-16T22:30:00Z', '2026-12-16T23:15:00Z', { title: 'Week 1 Wednesday', plan_name: 'Week 1 Wednesday' });
// 8:00 PM tonight, another coach's.
const OTHERS = cls('other', '2026-12-15T01:00:00Z', '2026-12-15T02:00:00Z', { coach_account_id: 'acct_other' });

const titleOf = (item: BoardClassInput) => item.title;
function dayProps(classes: BoardClassInput[], over: Partial<CoachFloorFocusProps> = {}): CoachFloorFocusProps {
  return {
    athletes: [{ id: 'a1', name: 'Pat Plain', readiness: 'UNKNOWN' }],
    athletesState: 'loaded',
    onSelectAthlete: jest.fn(),
    readinessState: 'loaded',
    sessionState: 'loaded',
    sessionLive: false,
    everythingElseHref: '#x',
    register: { state: 'loaded', last: { marks: new Map(), covered: new Set(['a1']) } },
    shownClass: null,
    stepsBoard: null,
    stepsPlan: null,
    accountRead: 'loaded',
    classBoard: buildClassBoard({ state: 'loaded', classes, accountId: ME, nowMs: NOW, titleOf }),
    day: buildBoardDay({ today: classesToday(classes, NOW), classes, accountId: ME, nowMs: NOW, titleOf }),
    saying: { line: 'Hands up, chin down.' },
    onRetryReads: jest.fn(),
    ...over,
  };
}
const slate = () => screen.getByRole('heading', { level: 3 }).closest('.cb-msg') as HTMLElement;
const timer = () => screen.getAllByRole('timer')[0];

describe('the board after the coach\'s last class', () => {
  it('names the class and its time, says its time is over, and gives the next class; the clock says the day, with no Seats dial', () => {
    render(<CoachFloorFocus {...dayProps([ENDED, WEDNESDAY])} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Week 1 Monday' })).toBeInTheDocument();
    expect(screen.getByText('5:00 PM - 6:00 PM. Workout: Week 1 Monday')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: BOARD_WORDS.timeOver })).toBeInTheDocument();
    expect(slate()).toHaveTextContent('Next class: Week 1 Wednesday, Wednesday Dec 16, 5:30 PM. Workout: Week 1 Wednesday.');
    expect(timer()).toHaveTextContent('No more classes today');
    // Overwatch 08:59Z and 09:10Z: no "No class" dial beside that clock.
    expect(screen.queryByRole('img', { name: /^Seats/ })).not.toBeInTheDocument();
    expect(screen.queryByText('No class')).not.toBeInTheDocument();
    // After class, no saying and no status line on the slate (GO question 1, change 3).
    expect(screen.queryByText('Hands up, chin down.')).not.toBeInTheDocument();
    expect(slate()).not.toHaveTextContent('No more classes today');
  });

  it('says the workout only when there was one; the next class keeps "No workout picked"', () => {
    const plain = { ...ENDED, plan_name: null };
    const tomorrow = cls('tue', '2026-12-15T22:45:00Z', '2026-12-15T23:45:00Z', { title: 'Open gym' });
    render(<CoachFloorFocus {...dayProps([plain, tomorrow])} />);
    expect(screen.getByText('5:00 PM - 6:00 PM')).toBeInTheDocument();
    expect(screen.queryByText(/No workout picked/, { selector: 'p:not(.cb-msg__line)' })).not.toBeInTheDocument();
    expect(slate()).toHaveTextContent('Next class: Open gym, Tuesday Dec 15, 5:45 PM. No workout picked.');
  });

  it('with another coach\'s class still listed, the clock says "You have no more classes today"', () => {
    render(<CoachFloorFocus {...dayProps([ENDED, OTHERS])} />);
    expect(timer()).toHaveTextContent('You have no more classes today');
  });

  it('a cancelled later class does not keep the day open, with or without another coach\'s class (change 2)', () => {
    const cancelled = cls('cx', '2026-12-15T01:00:00Z', '2026-12-15T02:00:00Z', { status: 'cancelled' });
    const { unmount } = render(<CoachFloorFocus {...dayProps([ENDED, cancelled])} />);
    expect(timer()).toHaveTextContent('No more classes today');
    expect(timer()).not.toHaveTextContent('No class for you today');
    expect(screen.getByRole('heading', { level: 3, name: BOARD_WORDS.timeOver })).toBeInTheDocument();
    unmount();
    render(<CoachFloorFocus {...dayProps([ENDED, cancelled, OTHERS])} />);
    expect(timer()).toHaveTextContent('You have no more classes today');
  });

  it('shows no number the page never read: no "were here", no steps reached, no minutes run', () => {
    render(<CoachFloorFocus {...dayProps([ENDED])} />);
    expect(slate()).not.toHaveTextContent(/were here|reached|min|planned/i);
    expect(screen.queryByText('Not read')).not.toBeInTheDocument();
  });

  it('keeps the "may be out of date" line with it when the schedule may be old', () => {
    render(<CoachFloorFocus {...dayProps([ENDED], {
      classBoard: buildClassBoard({ state: 'loaded', classes: [ENDED], accountId: ME, nowMs: NOW, titleOf, mayBeOld: true }),
    })} />);
    expect(screen.getByRole('heading', { level: 3, name: BOARD_WORDS.timeOver })).toBeInTheDocument();
    expect(screen.getByText(BOARD_WORDS.mayBeOld)).toBeInTheDocument();
  });
});

describe('the board on a day with no class for this coach', () => {
  it('shows the saying with the day\'s sentence under it, then the next class; no Seats dial', () => {
    render(<CoachFloorFocus {...dayProps([WEDNESDAY], { saying: { line: 'Stay busy.', by: 'A coach' } })} />);
    const quote = screen.getByText('Stay busy.');
    const heading = screen.getByRole('heading', { level: 3, name: 'No class today' });
    expect(quote.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('— A coach')).toBeInTheDocument();
    expect(slate()).toHaveTextContent('Next class: Week 1 Wednesday, Wednesday Dec 16, 5:30 PM.');
    expect(screen.getByRole('heading', { level: 2, name: 'The Floor' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Seats/ })).not.toBeInTheDocument();
  });

  it('says "No class for you today" when only another coach has a class, and no next class line when none is scheduled', () => {
    render(<CoachFloorFocus {...dayProps([OTHERS])} />);
    expect(screen.getByRole('heading', { level: 3, name: 'No class for you today' })).toBeInTheDocument();
    expect(slate()).not.toHaveTextContent('Next class');
  });

  it('a cancelled class is never the next class', () => {
    const cancelled = { ...WEDNESDAY, status: 'cancelled' as const };
    render(<CoachFloorFocus {...dayProps([cancelled])} />);
    expect(slate()).not.toHaveTextContent('Next class');
  });
});

describe('neither view while a read is out or failed', () => {
  const cases: Array<[string, Partial<CoachFloorFocusProps>]> = [
    ['the session read still out', { sessionState: 'loading' }],
    ['the session read failed with no earlier answer', { sessionState: 'error' }],
    ['the account read failed', { accountRead: 'failed' }],
    ['the account read still out', { accountRead: 'loading' }],
  ];
  it.each(cases)('%s, after the last class: no "Its time is over", and the Seats dial is there', (_name, over) => {
    render(<CoachFloorFocus {...dayProps([ENDED], over)} />);
    expect(screen.queryByText(BOARD_WORDS.timeOver)).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: /^Seats/ })).toBeInTheDocument();
  });

  it('the schedule read failed: neither view, the strip names it, and no saying', () => {
    // A day with no class here: with the schedule read, this is the saying's view.
    render(<CoachFloorFocus {...dayProps([WEDNESDAY], {
      classBoard: buildClassBoard({ state: 'error', classes: [], accountId: ME, nowMs: NOW, titleOf }),
    })} />);
    expect(screen.queryByText('Hands up, chin down.')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/today's classes/i);
  });

  it('a session running: neither view', () => {
    render(<CoachFloorFocus {...dayProps([ENDED], {
      sessionLive: true,
      liveRead: { currentBlockId: null, elapsedSeconds: 60, readAt: new Date(NOW).toISOString(), mayBeOld: false, openGym: true, planned: false },
    })} />);
    expect(screen.queryByText(BOARD_WORDS.timeOver)).not.toBeInTheDocument();
  });
});

describe('the day, from the classes themselves', () => {
  const day = (classes: BoardClassInput[], accountId = ME) => buildBoardDay({ today: classesToday(classes, NOW), classes, accountId, nowMs: NOW, titleOf });
  it('knows nothing until the account id is known', () => {
    expect(day([ENDED], '')).toBeNull();
  });
  it('a class still to come today keeps the day open, even when the board shows no class', () => {
    const later = cls('later', '2026-12-15T01:00:00Z', '2026-12-15T02:00:00Z');
    expect(day([ENDED, later])!.left).toBe(true);
    expect(boardDayView({ sessionLoaded: true, sessionLive: false, scheduleLoaded: true, accountLoaded: true, day: day([ENDED, later]) })).toBeNull();
  });
  it('the ended class is the latest held one; another coach\'s and a cancelled one are not', () => {
    const early = cls('early', '2026-12-14T14:00:00Z', '2026-12-14T15:00:00Z');
    const cancelled = cls('cx', '2026-12-14T23:00:00Z', '2026-12-14T23:30:00Z', { status: 'cancelled' });
    const others = cls('o', '2026-12-14T23:00:00Z', '2026-12-14T23:45:00Z', { coach_account_id: 'acct_other' });
    expect(day([early, ENDED, cancelled, others])!.ended?.id).toBe('ended');
  });
  it('takes today\'s classes from `today` as given, and the next class from the whole list', () => {
    // The ended class is only in the whole list: it is not today's unless `today` says so.
    const fromToday = buildBoardDay({ today: [], classes: [ENDED, WEDNESDAY], accountId: ME, nowMs: NOW, titleOf })!;
    expect(fromToday.ended).toBeNull();
    expect(fromToday.next?.id).toBe('wed');
    // And a class given as today's counts, the next class still found in the whole list only.
    const given = buildBoardDay({ today: [ENDED], classes: [WEDNESDAY], accountId: ME, nowMs: NOW, titleOf })!;
    expect(given.ended?.id).toBe('ended');
    expect(given.next?.id).toBe('wed');
  });

  it('a private session\'s title already ends with its time: the next class line says it once', () => {
    const privateTitle = (item: BoardClassInput) => (item.class_id === 'wed' ? 'Private session: Pat Plain, 5:30 PM' : item.title);
    const next = buildBoardDay({ today: [], classes: [WEDNESDAY], accountId: ME, nowMs: NOW, titleOf: privateTitle })!.next!;
    expect(nextClassWords(next)).toBe('Next class: Private session: Pat Plain, 5:30 PM, Wednesday Dec 16');
    expect(nextClassWords({ ...next, day: '' })).toBe('Next class: Private session: Pat Plain, 5:30 PM');
  });

  it('the next class on a later day names the day; today\'s does not', () => {
    expect(day([WEDNESDAY])!.next).toMatchObject({ day: 'Wednesday Dec 16', startTime: '5:30 PM' });
    const tonight = cls('t', '2026-12-15T01:00:00Z', '2026-12-15T02:00:00Z');
    expect(day([tonight])!.next).toMatchObject({ day: '', startTime: '8:00 PM' });
  });
});
