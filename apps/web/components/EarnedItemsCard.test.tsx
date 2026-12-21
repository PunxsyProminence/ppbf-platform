/**
 * @jest-environment jsdom
 */

/*
 * The earned card (lane FLOORCARD, FC-1b). What is worth a test:
 *   1. each kind says what it is, what earned it and when, in the words the
 *      app already uses for it;
 *   2. only what is earned: an empty kind is left out, nothing is counted,
 *      totalled or ranked, and nothing unearned is drawn;
 *   3. who marked a milestone is a coach by name, "you", or the parent, never
 *      an account;
 *   4. 'family' is framing only, and "why it matters" is drawn only when the
 *      server sent it (it sends it to the athlete and the coach only);
 *   5. no text under the 19.1px floor.
 */

import fs from 'node:fs';
import path from 'node:path';

import { render, screen } from '@testing-library/react';

import EarnedItemsCard, { SOURCE_WORDS, type EarnedItemsPayload } from './EarnedItemsCard';

const EMPTY: EarnedItemsPayload = {
  session_seals: [],
  milestones: [],
  recognitions: [],
  recognitions_capped: false,
  goals_reached: [],
  one_percent_club: [],
};

const NEXT = { created_at: '2026-11-22 18:00:00.000123+00', recognition_id: 'rec-1' };

const FULL: EarnedItemsPayload = {
  session_seals: [
    { sessions: 13, earned_on: '2026-11-20' },
    { sessions: 5, earned_on: '2026-10-02' },
  ],
  milestones: [
    {
      milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'coach', coach_display_name: 'Coach J.',
      note: 'Clean mile', awarded_at: '2026-11-21T18:00:00.000Z',
    },
    {
      milestone_key: 'craft.wraps_own_hands', awarded_by_role: 'self', coach_display_name: null,
      note: '', awarded_at: '2026-11-19T18:00:00.000Z',
    },
  ],
  recognitions: [
    {
      recognition_id: 'rec-1', coach_display_name: 'Coach J.', kind: 'left_it_better',
      note: 'Swept the ring', created_at: '2026-11-22T18:00:00.000Z',
    },
  ],
  recognitions_capped: false,
  goals_reached: [
    { goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z', why_it_matters: 'I quit last time' },
  ],
  one_percent_club: [
    { nomination_id: 'nom-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-11-23T18:00:00.000Z' },
  ],
};

describe('what each kind says', () => {
  test('the athlete reads each kind in the app\'s own words, with what earned it and when', () => {
    render(<EarnedItemsCard earned={FULL} audience="athlete" />);

    // Recognition: the coach's sentence, their words, their name, the day.
    expect(screen.getByText('You left this place better than you found it.')).toBeTruthy();
    expect(screen.getByText('“Swept the ring”')).toBeTruthy();
    expect(screen.getByText('— Coach J., Nov 22, 2026')).toBeTruthy();
    // 1% Club: how it started, in the 1% Club screen's words.
    expect(screen.getByText('Nominated by a coach · Nov 23, 2026')).toBeTruthy();
    // Goal reached: their own words and why it matters, which the server sent to the athlete.
    expect(screen.getByText('Skip rope for five minutes')).toBeTruthy();
    expect(screen.getByText('I quit last time')).toBeTruthy();
    // Milestones: who marked each.
    expect(screen.getByText('Marked by Coach J. · Nov 21, 2026')).toBeTruthy();
    expect(screen.getByText('You marked it · Nov 19, 2026')).toBeTruthy();
    // Session seals: the catalogue's words and the calendar day, which never moves a day.
    expect(screen.getByText('13 sessions logged')).toBeTruthy();
    expect(screen.getByText('Oct 2, 2026')).toBeTruthy();
  });

  test('a family reads the same items in the family words, with the athlete\'s own mark said as theirs', () => {
    const withoutWhy = {
      ...FULL,
      goals_reached: [{ goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z' }],
    };
    render(<EarnedItemsCard earned={withoutWhy} audience="family" />);

    expect(screen.getByText('Left the gym tidier than they found it.')).toBeTruthy();
    expect(screen.getByText('Has stuck with it — thirteen sessions')).toBeTruthy();
    expect(screen.getByText('They marked it themselves · Nov 19, 2026')).toBeTruthy();
    expect(screen.queryByText('You marked it · Nov 19, 2026')).toBeNull();
    expect(screen.getByRole('heading', { name: 'What the coaches have said' })).toBeTruthy();
    // "Why it matters" was not sent, so nothing stands in for it.
    expect(document.body.textContent).not.toContain('I quit last time');
  });

  test('a parent\'s mark reads as the parent\'s, never as a coach or the athlete', () => {
    const parentMark = {
      ...EMPTY,
      milestones: [{
        milestone_key: 'conditioning.plank_one_minute', awarded_by_role: 'parent', coach_display_name: null,
        note: '', awarded_at: '2026-11-18T18:00:00.000Z',
      }],
    };
    const { unmount } = render(<EarnedItemsCard earned={parentMark} audience="athlete" />);
    expect(screen.getByText('Marked by your parent or guardian · Nov 18, 2026')).toBeTruthy();
    unmount();
    render(<EarnedItemsCard earned={parentMark} audience="family" />);
    expect(screen.getByText('Marked by a parent or guardian · Nov 18, 2026')).toBeTruthy();
  });

  test('a membership raised from a milestone names it while the server sends it, and not otherwise', () => {
    const memberships = {
      ...EMPTY,
      one_percent_club: [
        { nomination_id: 'nom-a', source: 'milestone_surfaced', milestone_key: 'conditioning.mile_unbroken', decided_at: null },
        { nomination_id: 'nom-b', source: 'milestone_surfaced', milestone_key: null, decided_at: null },
      ],
    };
    render(<EarnedItemsCard earned={memberships} audience="athlete" />);
    expect(screen.getByText('Surfaced by a milestone · Ran a mile without stopping')).toBeTruthy();
    expect(screen.getByText('Surfaced by a milestone')).toBeTruthy();
  });

  test('an instant late in the gym\'s evening is that gym day, not the next UTC day', () => {
    // 02:00 UTC on the 23rd is the evening of the 22nd in the gym's zone.
    const late = {
      ...EMPTY,
      recognitions: [{ ...FULL.recognitions[0], created_at: '2026-11-23T02:00:00.000Z' }],
    };
    render(<EarnedItemsCard earned={late} audience="athlete" />);
    expect(screen.getByText('— Coach J., Nov 22, 2026')).toBeTruthy();
  });

  test('a recognition of a kind the catalogue does not know still shows, by its kind, as the panel does', () => {
    render(<EarnedItemsCard earned={{ ...EMPTY, recognitions: [{ ...FULL.recognitions[0], kind: 'new_kind' }] }} audience="athlete" />);
    expect(screen.getByText('new_kind', { exact: false })).toBeTruthy();
  });

  test('a first-session seal reads as the catalogue\'s "Walked in"', () => {
    render(<EarnedItemsCard earned={{ ...EMPTY, session_seals: [{ sessions: 1, earned_on: '2026-09-02' }] }} audience="athlete" />);
    expect(screen.getByText('Walked in')).toBeTruthy();
  });

  test('how a membership started is the 1% Club screen\'s own words, key for key', () => {
    const screenSource = fs.readFileSync(
      path.resolve(__dirname, '../app/coach/one-percent-club/page.tsx'),
      'utf8',
    );
    const block = /const SOURCE_LABEL[^=]*=\s*\{([\s\S]*?)\};/.exec(screenSource)?.[1] ?? '';
    const theirs = Object.fromEntries([...block.matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
    expect(Object.keys(theirs).length).toBeGreaterThan(0);
    expect(SOURCE_WORDS).toEqual(theirs);
  });
});

describe('only what is earned', () => {
  test('a kind with nothing in it is left out, not drawn empty', () => {
    // Each render leaves every kind but one empty, so each kind's guard is met from both sides.
    const { unmount } = render(<EarnedItemsCard earned={{ ...EMPTY, goals_reached: FULL.goals_reached }} audience="athlete" />);
    // FC-2c: the Locker's finish and pin come first, for every reader.
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Your Locker', 'Goals reached']);
    unmount();
    render(<EarnedItemsCard earned={{ ...EMPTY, session_seals: FULL.session_seals }} audience="athlete" />);
    // FC-2c: the Locker's finish and pin come first, for every reader.
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Your Locker', 'Sessions']);
  });

  test('nothing is counted, totalled, ranked or shown as still to earn', () => {
    render(<EarnedItemsCard earned={FULL} audience="athlete" />);
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/total|rank|score|points|next|ahead|locked|unearned/i);
    // Every number on the card is a date, a seal's own words or the club's name. Take those out
    // and no digit is left, so no count of anything can hide in a sentence.
    const withoutAllowed = text
      .replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g, '')
      .replace(/1% Club/g, '')
      .replace(/(5|13) sessions logged/g, '');
    expect(withoutAllowed).not.toMatch(/\d/);
  });

  test.each([
    ['session_seals', FULL.session_seals],
    ['milestones', FULL.milestones],
    ['recognitions', FULL.recognitions],
    ['goals_reached', FULL.goals_reached],
    ['one_percent_club', FULL.one_percent_club],
  ] as const)('an athlete whose only items are %s is not told "nothing here yet"', (kind, items) => {
    render(<EarnedItemsCard earned={{ ...EMPTY, [kind]: items }} audience="athlete" />);
    expect(document.body.textContent).not.toContain('Nothing here yet');
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  test('a stored mark the catalogue does not know, or a session count, is not listed as a milestone', () => {
    render(
      <EarnedItemsCard
        earned={{
          ...EMPTY,
          milestones: [
            { milestone_key: 'no.such.milestone', awarded_by_role: 'coach', coach_display_name: 'Coach J.', note: '', awarded_at: '2026-11-21T18:00:00.000Z' },
            // Sessions come from the session rows, not from a stored mark.
            { milestone_key: 'consistency.233', awarded_by_role: 'self', coach_display_name: null, note: '', awarded_at: '2026-11-21T18:00:00.000Z' },
          ],
        }}
        audience="athlete"
      />,
    );
    expect(screen.getByText('Nothing here yet. What you earn in this gym shows up here.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('233');
    expect(document.body.textContent).not.toContain('no.such.milestone');
  });

  test('an athlete with nothing yet gets one plain line, not a row of empty slots', () => {
    render(<EarnedItemsCard earned={EMPTY} audience="athlete" />);
    expect(screen.getByText('Nothing here yet. What you earn in this gym shows up here.')).toBeTruthy();
    // FC-2c: the Locker's finish (and pin) shows for every reader, earned or not; no kind is drawn empty.
    expect(screen.queryAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Your Locker']);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  test('a full page of recognitions says older ones are still kept; a short one does not', () => {
    const { unmount } = render(<EarnedItemsCard earned={FULL} audience="athlete" />);
    expect(screen.queryByText('The newest are shown here. Older ones are still kept.')).toBeNull();
    unmount();
    render(<EarnedItemsCard earned={{ ...FULL, athlete_id: 'ath-1', recognitions_capped: true, recognitions_next: NEXT }} audience="athlete" />);
    expect(screen.getByText('The newest are shown here. Older ones are still kept.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
  });
});

test('no text on the card is set under the 19.1px floor (--t-md)', () => {
  const { container } = render(<EarnedItemsCard earned={{ ...FULL, athlete_id: 'ath-1', recognitions_capped: true, recognitions_next: NEXT }} audience="athlete" />);
  const html = container.innerHTML;
  expect(html).not.toMatch(/--t-(xs|sm)\b/);
  expect(html).not.toMatch(/\bt-label\b|\btcard-sub\b|\bt-muted\b/);
  expect(html).toMatch(/--t-md/);
});
