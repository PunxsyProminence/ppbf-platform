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
 *      development goal is marked as theirs, item by item, and never looks
 *      like a certification, even when the two parts sit together;
 *   4. two versions of one drill are told apart;
 *   5. every date is the right day: a calendar day as stored, an instant as
 *      the gym's day (an evening in Eastern time is not the next UTC day);
 *   6. no text under the 19.1px floor.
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

    const sessions = within(section('Sessions coached')).getAllByRole('listitem').map((item) => item.textContent);
    expect(sessions).toEqual(['13 sessions coachedMar 2, 2026', '5 sessions coachedJan 5, 2026']);

    const certifications = within(section('Certifications held')).getAllByRole('listitem').map((item) => item.textContent);
    expect(certifications).toEqual(['SafeSport CoreU.S. Center for SafeSport · Issued Jan 10, 2026']);

    expect(within(section('Your own development goals, completed')).getByText('Wrap hands for the whole class')).toBeTruthy();
  });

  test('two versions of one drill are told apart', () => {
    render(<AdultEarnedCard earned={COACH} />);

    const drills = section('Drills floor-tested');
    const items = within(drills).getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(items).toEqual(['Slip lineVersion 2 · Mar 1, 2026', 'Slip lineVersion 1 · Jan 5, 2026']);
  });

  test('with another part between them, a coach\'s own goals are kept away from the certifications', () => {
    render(<AdultEarnedCard earned={COACH} />);

    const order = headings();
    const goals = order.indexOf('Your own development goals, completed');
    const certifications = order.indexOf('Certifications held');
    expect(Math.abs(goals - certifications)).toBeGreaterThan(1);
  });

  test('a coach\'s own goal never looks like a certification, even with the two parts side by side', () => {
    // A new coach: a certification and a completed goal, and nothing else, so the two sections meet.
    render(
      <AdultEarnedCard
        earned={{
          ...COACH,
          sessions_coached: [],
          drills_floor_tested: [],
          development_goals_completed: [{ goal_id: 'cdg-1', title: 'SafeSport refresher' }],
        }}
      />,
    );

    const goal = within(section('Your own development goals, completed')).getByRole('listitem');
    const certification = within(section('Certifications held')).getByRole('listitem');
    expect(goal.textContent).toBe('SafeSport refresherYour own goal, not a certification');
    expect(goal.className).not.toBe(certification.className);
    expect(goal.className).not.toContain('brass');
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
            // 9pm Eastern on 3 February is already 4 February in UTC.
            { goal_id: 'fg-1', title: 'Shadowbox at home', completed_at: '2026-02-04T02:00:00.000Z', child_name: 'Avery Doe' },
          ],
        }}
      />,
    );

    const goals = within(section('Family goals met')).getAllByRole('listitem').map((item) => item.textContent);
    expect(goals).toEqual(['Shadowbox at homeAvery Doe · Feb 3, 2026']);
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
    const { container } = render(<AdultEarnedCard earned={COACH} />);

    // Each piece of text on its own, so a date never runs into the next heading.
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const pieces: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) pieces.push(node.textContent ?? '');
    const text = pieces.join(' | ');
    expect(text).not.toMatch(/\btotal\b/i);
    expect(text).not.toMatch(/\bhours?\b/i);
    // The only numbers are a seal's rung ("13 sessions coached"), a drill's version and the dates.
    expect(text).not.toMatch(/\b\d+\s*(?:seals?|items?|certifications?|drills?|goals?|parts?|sessions?(?! coached))\b/i);
    expect(text).not.toMatch(/\b\d+\s*(?:of|\/)\s*\d+\b/);
    for (const element of Array.from(container.querySelectorAll('*'))) {
      if (element.children.length === 0) expect(element.textContent?.trim()).not.toMatch(/^\d+$/);
    }
  });

  test('no text on the card is set under the 19.1px floor (--t-md)', () => {
    const { container } = render(
      <AdultEarnedCard
        earned={{
          ...COACH,
          parts: [...COACH.parts, 'family_goals_met'],
          family_goals_met: [{ goal_id: 'fg-1', title: 'Shadowbox at home', completed_at: '2026-02-04T02:00:00.000Z', child_name: 'Avery Doe' }],
        }}
      />,
    );
    const html = container.innerHTML;
    expect(html).not.toMatch(/--t-(xs|sm)\b|\btext-(xs|sm)\b|text-\[\d/);
    expect(html).not.toMatch(/\bt-label\b|\btcard-sub\b|\bt-muted\b|\bt-eyebrow\b/);
    expect(html).toMatch(/--t-md/);
  });
});
