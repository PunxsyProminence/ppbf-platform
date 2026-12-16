/**
 * @jest-environment jsdom
 */

/**
 * My Corner on its own: what it may say about the athlete's day, and what it
 * must never do. It fetches nothing; "checked in" appears only when the session
 * read answered and found an open session; a read in flight or a failed read
 * says so instead of "not checked in"; and Report pain is always there, first,
 * and never waits on anything.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

import AthleteCorner, { type AthleteCornerProps } from './AthleteCorner';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

function props(overrides: Partial<AthleteCornerProps> = {}): AthleteCornerProps {
  return {
    sessionState: 'loaded',
    identityState: 'resolved',
    checkedInAt: null,
    checkingIn: false,
    onCheckIn: jest.fn(),
    onRetrySession: jest.fn(),
    coachWork: { status: 'read', count: 0 },
    onOpenFloor: jest.fn(),
    goals: { status: 'read', count: 1 },
    onOpenGoals: jest.fn(),
    onReportPain: jest.fn(),
    onAskShadow: jest.fn(),
    ...overrides,
  };
}

let fetchSpy: jest.Mock;

beforeEach(() => {
  fetchSpy = jest.fn();
  global.fetch = fetchSpy as unknown as typeof fetch;
});

const checkIn = () => within(document.querySelector('[data-section="check-in"]') as HTMLElement);

test('renders and every control in it makes no request of its own', () => {
  const p = props();
  render(<AthleteCorner {...p} />);
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(p.onCheckIn).toHaveBeenCalledTimes(1);
  expect(p.onReportPain).toHaveBeenCalledTimes(1);
  expect(p.onOpenFloor).toHaveBeenCalledTimes(1);
  expect(p.onOpenGoals).toHaveBeenCalledTimes(1);
  expect(p.onAskShadow).toHaveBeenCalledTimes(1);
});

describe('check-in says only what the session read said', () => {
  test('no open session: not checked in, and Start check-in calls the workspace handler', () => {
    const p = props();
    render(<AthleteCorner {...p} />);
    expect(checkIn().getByText('Training has not started today.')).toBeTruthy();
    fireEvent.click(checkIn().getByRole('button', { name: 'Start training' }));
    expect(p.onCheckIn).toHaveBeenCalledTimes(1);
  });

  test('an open session: checked in, with its time, and no second check-in offered', () => {
    render(<AthleteCorner {...props({ checkedInAt: '4:05 PM' })} />);
    expect(checkIn().getByText('Training started 4:05 PM.')).toBeTruthy();
    expect(checkIn().queryByRole('button', { name: 'Start training' })).toBeNull();
  });

  test('a read still in flight is said as checking -- never as checked in, never as not', () => {
    render(<AthleteCorner {...props({ sessionState: 'loading' })} />);
    const panel = document.querySelector('[data-section="check-in"]') as HTMLElement;
    expect(panel.textContent).toContain('Checking whether your training has started...');
    expect(panel.textContent).not.toMatch(/Training started |Training has not started|Training not started/i);
    expect(checkIn().queryByRole('button', { name: 'Start training' })).toBeNull();
  });

  test('a failed read is said as a failure, offers a retry of the same read, and no check-in', () => {
    const p = props({ sessionState: 'unavailable' });
    render(<AthleteCorner {...p} />);
    const panel = document.querySelector('[data-section="check-in"]') as HTMLElement;
    expect(within(panel).getByRole('alert').textContent).toContain('Could not tell whether your training has started');
    expect(panel.textContent).not.toMatch(/Training started |Training has not started|Training not started/i);
    expect(checkIn().queryByRole('button', { name: 'Start training' })).toBeNull();
    fireEvent.click(checkIn().getByRole('button', { name: 'Try again' }));
    expect(p.onRetrySession).toHaveBeenCalledTimes(1);
  });

  test('an athlete who is not signed in as one is told so, and offered no check-in', () => {
    render(<AthleteCorner {...props({ identityState: 'unavailable', sessionState: 'loading' })} />);
    expect(checkIn().getByText(/needs an athlete sign-in/)).toBeTruthy();
    expect(checkIn().queryByRole('button', { name: 'Start training' })).toBeNull();
  });

  test('a check-in in progress says so and cannot be pressed twice', () => {
    render(<AthleteCorner {...props({ checkingIn: true })} />);
    const button = checkIn().getByRole('button', { name: 'Starting…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});

describe('Report pain', () => {
  test('is the first thing in the corner', () => {
    render(<AthleteCorner {...props()} />);
    const first = document.querySelector('.athlete-corner__grid > *') as HTMLElement;
    expect(first.getAttribute('data-section')).toBe('pain');
  });

  test('is there and pressable while every read is loading or has failed', () => {
    for (const overrides of [
      { sessionState: 'loading', identityState: 'loading', coachWork: { status: 'loading' }, goals: { status: 'loading' } },
      { sessionState: 'unavailable', identityState: 'unavailable', coachWork: { status: 'unavailable' }, goals: { status: 'unavailable' } },
    ] as Array<Partial<AthleteCornerProps>>) {
      const p = props(overrides);
      const { unmount } = render(<AthleteCorner {...p} />);
      const button = screen.getByRole('button', { name: 'Report pain or soreness' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
      expect(p.onReportPain).toHaveBeenCalledTimes(1);
      unmount();
    }
  });
});

describe('counts are only numbers when a read answered', () => {
  test.each([
    [{ status: 'loading' }, 'Checking...'],
    [{ status: 'unavailable' }, 'Not available right now.'],
    [{ status: 'read', count: 0 }, 'No assigned work recorded.'],
    [{ status: 'read', count: 2 }, '2 still to do.'],
  ] as const)('coach work %j reads "%s"', (coachWork, line) => {
    render(<AthleteCorner {...props({ coachWork })} />);
    const panel = document.querySelector('[data-section="coach-work"]') as HTMLElement;
    expect(panel.textContent).toContain(line);
  });

  test.each([
    [{ status: 'loading' }, 'Checking...'],
    [{ status: 'unavailable' }, 'Not available right now.'],
    [{ status: 'read', count: 0 }, 'No active goals recorded.'],
    [{ status: 'read', count: 3 }, '3 active.'],
  ] as const)('goals %j reads "%s"', (goals, line) => {
    render(<AthleteCorner {...props({ goals })} />);
    const panel = document.querySelector('[data-section="goals"]') as HTMLElement;
    expect(panel.textContent).toContain(line);
  });
});

test('says nothing about clearance', () => {
  render(<AthleteCorner {...props({ checkedInAt: '4:05 PM' })} />);
  expect(document.body.textContent).not.toMatch(/clear/i);
});

/* Review findings, 2026-10-03. */
test('after a check-out today, the corner says checked out -- not "not checked in" -- and offers a fresh check-in', () => {
  render(<AthleteCorner {...props({ checkedOutToday: true })} />);
  const panel = document.querySelector('[data-section="check-in"]') as HTMLElement;
  expect(panel.textContent).toContain('Training ended today.');
  expect(panel.textContent).not.toContain('Training has not started today.');
  expect(checkIn().getByRole('button', { name: 'Start training' })).toBeTruthy();
});

test('a check-in that failed is said in the corner, where the tap was', () => {
  render(<AthleteCorner {...props({ checkInFailed: true })} />);
  expect(checkIn().getByRole('alert').textContent).toContain('Training did not start');
});

test('the training-hold notice sits right after the pain report, never ahead of it', () => {
  render(<AthleteCorner {...props({ afterPain: <p>Training is paused for you right now</p> })} />);
  const cells = Array.from(document.querySelectorAll('.athlete-corner__grid > *'));
  expect(cells[0].getAttribute('data-section')).toBe('pain');
  expect(cells[1].textContent).toBe('Training is paused for you right now');
});

/* Lane U3 B4: the workspace's End training sits right under "Training started",
   full width, and nowhere else the corner draws. The corner only places it. */
describe('the End training slot', () => {
  const slot = <button type="button">End training</button>;
  const endCell = () => document.querySelector('[data-section="end-training"]');

  test('with an open session it comes right after the Start training panel, full width', () => {
    render(<AthleteCorner {...props({ checkedInAt: '4:05 PM', endTraining: slot })} />);
    const cells = Array.from(document.querySelectorAll('.athlete-corner__grid > *'));
    const at = cells.findIndex((cell) => cell.getAttribute('data-section') === 'check-in');
    expect(cells[at].textContent).toContain('Training started 4:05 PM.');
    expect(cells[at + 1]).toBe(endCell());
    expect(endCell()?.classList.contains('athlete-corner__wide')).toBe(true);
    expect(screen.getAllByRole('button', { name: 'End training' })).toHaveLength(1);
  });

  test.each([
    ['no open session', { checkedInAt: null }],
    ['the session read still in flight', { checkedInAt: '4:05 PM', sessionState: 'loading' as const }],
    ['the session read failed', { checkedInAt: '4:05 PM', sessionState: 'unavailable' as const }],
    ['no athlete sign-in', { checkedInAt: '4:05 PM', identityState: 'unavailable' as const }],
  ])('is not drawn with %s', (_why, overrides) => {
    render(<AthleteCorner {...props({ ...overrides, endTraining: slot })} />);
    expect(endCell()).toBeNull();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
  });
});

/* Lane U3 B4, Q-SPAR A and Q-CONFIRM A: once no session is open, the slot
   under Start training holds the after-sparring check; the line can be
   reached for scrolling. */
describe('the after-sparring slot and the line', () => {
  const check = <p>After sparring: do you have any of these right now?</p>;
  const afterCell = () => document.querySelector('[data-section="after-sparring"]');

  test('with no open session it comes right after the Start training panel', () => {
    render(<AthleteCorner {...props({ afterEnd: check, checkedOutToday: true })} />);
    const cells = Array.from(document.querySelectorAll('.athlete-corner__grid > *'));
    const at = cells.findIndex((cell) => cell.getAttribute('data-section') === 'check-in');
    expect(cells[at + 1]).toBe(afterCell());
    expect(afterCell()?.textContent).toContain('After sparring');
  });

  test.each([
    ['a session open', { checkedInAt: '4:05 PM' }],
    ['the session read still in flight', { sessionState: 'loading' as const }],
    ['the session read failed', { sessionState: 'unavailable' as const }],
  ])('is not drawn with %s', (_why, overrides) => {
    render(<AthleteCorner {...props({ ...overrides, afterEnd: check })} />);
    expect(afterCell()).toBeNull();
  });

  test('checkInLineRef reaches the "Training ..." line', () => {
    const ref = React.createRef<HTMLParagraphElement>();
    render(<AthleteCorner {...props({ checkedOutToday: true, checkInLineRef: ref })} />);
    expect(ref.current?.textContent).toBe('Training ended today. Start again if you are back on the floor.');
  });
});

/* Lane AS-8 (Overwatch Q13 A on #2020; OD-2026-11-20-001): the scheduler link
   reads the page title, and the work count says whose work it is. "From your
   coach" stays the messages block's (FromYourCoach). */
test('the corner says "Your coach\'s work" and "Open Schedule"', () => {
  render(<AthleteCorner {...props()} />);
  const work = within(document.querySelector('[data-section="coach-work"]') as HTMLElement);
  expect(work.getByText("Your coach's work")).toBeTruthy();
  expect(screen.queryByText('From your coach')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open Schedule' }).getAttribute('href')).toBe('/schedule');
  expect(screen.queryByRole('link', { name: 'Open Scheduler' })).toBeNull();
});

describe('the arrival slot (ARRIVAL-1 PR b)', () => {
  const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  test('sits after Report pain and the hold notice, before Start training', () => {
    render(
      <AthleteCorner
        {...props({
          afterPain: <p>Hold notice</p>,
          beforeTraining: <><section aria-label="I'm here card" /><section aria-label="How I feel card" /></>,
        })}
      />,
    );
    const order = [
      screen.getByRole('button', { name: 'Report pain or soreness' }),
      screen.getByText('Hold notice'),
      screen.getByRole('region', { name: "I'm here card" }),
      screen.getByRole('region', { name: 'How I feel card' }),
      screen.getByRole('button', { name: 'Start training' }),
    ];
    order.slice(1).forEach((element, index) => expect(precedes(order[index], element)).toBe(true));
    // Not set on a second leather panel: what goes there brings its own ground.
    const slot = screen.getByRole('region', { name: "I'm here card" }).parentElement as HTMLElement;
    expect(slot.className).not.toMatch(/athlete-corner__(wide|panel)/);
  });

  test('draws nothing when it is not given', () => {
    const { container } = render(<AthleteCorner {...props()} />);
    expect(container.querySelector('[data-section="arrival"]')).toBeNull();
  });
});
