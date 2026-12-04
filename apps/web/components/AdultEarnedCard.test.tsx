/**
 * @jest-environment jsdom
 */

/*
 * The adult kinds of the earned card (lane FLOORCARD, FC-3b; plan section 4).
 * What is worth a test:
 *   1. each part the role carries is drawn with what earned it, and a part the
 *      role does not carry is never drawn, whatever the reply holds;
 *   2. a part with nothing in it is left out, and a card with nothing at all
 *      (the board's, until FC-6) says only that nothing is on it yet;
 *   3. never a total, a count of items or an hours figure; a coach's own
 *      development goal is labelled as theirs and never sits beside a
 *      certification as if it were one;
 *   4. two versions of one drill are told apart.
 */

import { render, screen, within } from '@testing-library/react';

import { AdultEarnedCard, type AdultEarnedPayload } from './EarnedItemsCard';

const EMPTY: AdultEarnedPayload = {
  parts: [],
  sessions_coached: [],
  drills_floor_tested: [],
  development_goals_completed: [],
  certifications: [],
  family_goals_met: [],
};

const COACH: AdultEarnedPayload = {
  ...EMPTY,
  parts: ['sessions_coached', 'drills_floor_tested', 'development_goals_completed', 'certifications'],
  sessions_coached: [
    { sessions: 13, earned_on: '2026-03-02' },
    { sessions: 5, earned_on: '2026-01-05' },
  ],
  drills_floor_tested: [
    { drill_id: 'drl-slip-2', name: 'Slip line', version: 2, tested_at: '2026-03-01T15:00:00.000Z' },
    { drill_id: 'drl-slip', name: 'Slip line', version: 1, tested_at: '2026-01-05T15:00:00.000Z' },
  ],
  development_goals_completed: [{ goal_id: 'cdg-1', title: 'Wrap hands for the whole class' }],
  certifications: [
    { clearance_type_id: 'ct-safesport', name: 'SafeSport Core', issuing_authority: 'U.S. Center for SafeSport', issued_on: '2026-01-10' },
  ],
};

function headings(): string[] {
  return screen.queryAllByRole('heading', { level: 2 }).map((heading) => heading.textContent ?? '');
}

function section(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 2, name });
  return heading.closest('section') as HTMLElement;
}

describe('an adult\'s earned card', () => {
  test('a coach\'s card: every part, each with what earned it', () => {
    render(<AdultEarnedCard earned={COACH} />);

    expect(headings()).toEqual(['Certifications held', 'Sessions coached', 'Drills floor-tested', 'Your own development goals, completed']);

    const sessions = section('Sessions coached');
    expect(within(sessions).getByText('13 sessions coached')).toBeTruthy();
    expect(within(sessions).getByText('5 sessions coached')).toBeTruthy();

    const certifications = section('Certifications held');
    expect(within(certifications).getByText('SafeSport Core')).toBeTruthy();
    expect(certifications.textContent).toContain('U.S. Center for SafeSport');
    expect(certifications.textContent).toContain('Issued');

    expect(within(section('Your own development goals, completed')).getByText('Wrap hands for the whole class')).toBeTruthy();
  });

  test('two versions of one drill are told apart', () => {
    render(<AdultEarnedCard earned={COACH} />);

    const drills = section('Drills floor-tested');
    const items = within(drills).getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Slip line');
    expect(items[0]).toContain('Version 2');
    expect(items[1]).toContain('Version 1');
  });

  test('a coach\'s own goal is never beside a certification', () => {
    render(<AdultEarnedCard earned={COACH} />);

    const order = headings();
    const goals = order.indexOf('Your own development goals, completed');
    const certifications = order.indexOf('Certifications held');
    expect(Math.abs(goals - certifications)).toBeGreaterThan(1);
  });

  test('a part the role does not carry is never drawn, whatever the reply holds', () => {
    render(<AdultEarnedCard earned={{ ...COACH, parts: ['certifications'] }} />);

    expect(headings()).toEqual(['Certifications held']);
    expect(document.body.textContent).not.toContain('sessions coached');
    expect(document.body.textContent).not.toContain('Slip line');
  });

  test('a part with nothing in it is left out, not drawn empty', () => {
    render(<AdultEarnedCard earned={{ ...COACH, sessions_coached: [], drills_floor_tested: [] }} />);

    expect(headings()).toEqual(['Certifications held', 'Your own development goals, completed']);
  });

  test('a parent\'s card: the family goals met, each with the child and the day', () => {
    render(
      <AdultEarnedCard
        earned={{
          ...EMPTY,
          parts: ['family_goals_met'],
          family_goals_met: [
            { goal_id: 'fg-1', title: 'Shadowbox at home', completed_at: '2026-02-03T18:00:00.000Z', child_name: 'Avery Doe' },
          ],
        }}
      />,
    );

    const goals = section('Family goals met');
    expect(within(goals).getByText('Shadowbox at home')).toBeTruthy();
    expect(goals.textContent).toContain('Avery Doe');
  });

  test.each([
    ['the board\'s card, empty until FC-6', { ...EMPTY }],
    ['a card whose parts hold nothing yet', { ...EMPTY, parts: ['certifications', 'sessions_coached'] }],
  ] as const)('%s says only that nothing is on it yet', (_name, earned) => {
    render(<AdultEarnedCard earned={earned as AdultEarnedPayload} />);

    expect(headings()).toEqual([]);
    expect(screen.getByText('Nothing here yet.')).toBeTruthy();
  });

  test('never a total, a count of items or hours', () => {
    render(<AdultEarnedCard earned={COACH} />);

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\btotal\b/i);
    expect(text).not.toMatch(/\bhours?\b/i);
    expect(text).not.toMatch(/\b\d+ (items|certifications|drills|goals)\b/i);
  });
});
