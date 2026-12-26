/**
 * @jest-environment jsdom
 */

import { render, screen } from '@testing-library/react';

import FightCard from './FightCard';
import type { FightCardPayload } from './profileClient';

// The faces on a fight card are fetched by the CARD, not by anybody's account
// id, so a family's card -- which carries no account id at all
// (OD-2026-10-06-025 ruling 2; F-119) -- still shows both portraits, and no
// address the page requests names an account.

function card(overrides: Partial<FightCardPayload> = {}): FightCardPayload {
  return {
    accountId: null,
    displayName: 'Marisol Vance',
    initials: 'MV',
    ringName: null,
    corner: 'none',
    cornerLabel: 'No corner',
    program: 'youth_mentorship',
    programLabel: 'Youth Mentorship Program',
    coachName: 'Ray Nolan',
    coachAccountId: null,
    coachPhotoAvailable: true,
    coachInitials: 'RN',
    timeAtGym: '9 months',
    photoAvailable: false,
    portraitPath: '/api/pilot/profile/card/photo?athlete_id=ath-1',
    coachPortraitPath: '/api/pilot/profile/card/coach-photo?athlete_id=ath-1&coach_name=Ray%20Nolan',
    ...overrides,
  };
}

function imageSources(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src') ?? '');
}

describe('FightCard coach portrait', () => {
  test('a family card with no coach id still shows the coach, fetched by the card', () => {
    const { container } = render(<FightCard card={card()} />);
    expect(imageSources(container)).toEqual([
      '/api/pilot/profile/card/coach-photo?athlete_id=ath-1&coach_name=Ray%20Nolan',
    ]);
  });

  test('the card’s own face is fetched by the card’s path, never an account id', () => {
    const { container } = render(<FightCard card={card({ photoAvailable: true })} />);
    const sources = imageSources(container);
    expect(sources).toEqual([
      '/api/pilot/profile/card/photo?athlete_id=ath-1',
      '/api/pilot/profile/card/coach-photo?athlete_id=ath-1&coach_name=Ray%20Nolan',
    ]);
    for (const src of sources) expect(src).not.toContain('@');
  });

  test('a card with no path shows the plate and requests nothing', () => {
    const { container } = render(
      <FightCard card={card({ photoAvailable: true, portraitPath: null, coachPortraitPath: null })} />,
    );
    expect(imageSources(container)).toEqual([]);
  });

  test('a staff card that does carry the id never puts it in an address', () => {
    const { container } = render(
      <FightCard card={card({ accountId: 'acct-athlete', coachAccountId: 'acct-coach-7f3a' })} />,
    );
    const sources = imageSources(container);
    expect(sources).toEqual(['/api/pilot/profile/card/coach-photo?athlete_id=ath-1&coach_name=Ray%20Nolan']);
    for (const src of sources) expect(src).not.toContain('acct-coach-7f3a');
  });

  test('no released coach portrait means the plate and no request at all', () => {
    const { container } = render(<FightCard card={card({ coachPhotoAvailable: false })} />);
    expect(imageSources(container)).toEqual([]);
  });
});

/* Parent walk 2026-10-19 item 8: Jason 2026-10-19, Q3 "A: Hide until chosen
   (Rec.)". The words carry a chosen corner (Law 3); no choice, no line. */
describe('the corner line', () => {
  it('is absent until a corner is chosen', () => {
    const { container } = render(<FightCard card={card({ corner: 'none', cornerLabel: 'No corner chosen' })} />);
    expect(screen.queryByText('No corner chosen')).toBeNull();
    expect(container.querySelector('.fightcard-corner')).toBeNull();
  });

  it('names a chosen corner in words', () => {
    render(<FightCard card={card({ corner: 'red', cornerLabel: 'Red corner' })} />);
    expect(screen.getByText('Red corner')).toBeTruthy();
  });
});

/* UI walk 2026-12-23, U-09: a staff member's own card carries no athlete-only
   lines. Every other card reads as before. */
describe('a staff member’s own card', () => {
  const staff = () => ({
    ...card({
      accountId: 'acct-coach',
      displayName: 'Ray Nolan',
      program: 'unstated',
      programLabel: 'Program not recorded',
      coachName: null,
      coachPortraitPath: null,
      timeAtGym: '2 years at the gym',
    }),
    staffOwnCard: true,
  });

  it('has no coach of record and no program line, and keeps time at the gym', () => {
    const { container } = render(<FightCard card={staff()} />);
    expect(screen.queryByText('In your corner')).toBeNull();
    expect(screen.queryByText('No coach of record yet')).toBeNull();
    expect(container.querySelector('.fightcard-programme')).toBeNull();
    expect(screen.getByText('At the gym')).toBeTruthy();
    expect(screen.getByText('2 years at the gym')).toBeTruthy();
  });

  it('leaves an athlete’s card saying what it said before', () => {
    render(
      <FightCard
        card={{
          ...card({ program: 'unstated', programLabel: 'Program not recorded', coachName: null }),
          staffOwnCard: false,
        }}
      />,
    );
    expect(screen.getByText('In your corner')).toBeTruthy();
    expect(screen.getByText('No coach of record yet')).toBeTruthy();
    expect(screen.getByText('Program not recorded')).toBeTruthy();
  });
});
