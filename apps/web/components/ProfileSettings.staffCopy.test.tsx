/**
 * @jest-environment jsdom
 */

/**
 * UI walk 2026-12-23, U-09 part 2: the ring-name line says who can really see
 * and clear it (POST /api/pilot/profile/nickname/clear, resolveRelationship),
 * and a staff member is not offered a program that no card of theirs shows.
 */

import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';

import ProfileSettings from './ProfileSettings';

jest.mock('next/navigation', () => ({
  usePathname: () => '/profile',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('./FightCard', () => ({ __esModule: true, default: () => null }));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

async function open(hasAthleteRecord: boolean | null | undefined, card: unknown): Promise<string> {
  const settings = {
    nickname: null, nickname_locked: false, corner: 'none', program: 'unstated',
    has_athlete_record: hasAthleteRecord, has_photo: false, photo_review_state: 'none',
  };
  global.fetch = jest.fn(async (url: string) => (
    String(url).includes('/api/pilot/profile/me')
      ? { ok: true, json: async () => ({ settings, card }) }
      : { ok: false, json: async () => ({}) }
  )) as unknown as typeof fetch;
  render(<ProfileSettings />);
  const heading = await screen.findByRole('heading', { name: 'Your ring name' });
  return (heading.parentElement!.querySelector('p')!.textContent ?? '').replace(/\s+/g, ' ');
}

test('an athlete is told who sees it under 18 and as an adult, and who can clear it', async () => {
  const line = await open(true, {});
  expect(line).toContain(
    'Coaches at your gym can see it. While you are under 18, so can a parent or guardian linked to you; '
      + 'once you are 18 they cannot, and gym administrators can.',
  );
  expect(line).not.toContain('Your coaches and your guardians');
  expect(line).toContain('You can remove your own ring name with Clear it.');
  expect(line).toContain(
    'Someone else can also take it down: any coach at the gym, a gym administrator or, while you are '
      + 'under 18, a parent or guardian linked to you.',
  );
  expect(line).not.toContain('72');
  expect(screen.getByRole('heading', { name: 'Your program' })).toBeInTheDocument();
});

test('a staff member is told only a gym administrator can take it down, and gets no program picker', async () => {
  const line = await open(false, { staffOwnCard: true });
  expect(line).toContain('The only other person who can take it down is a gym administrator.');
  expect(line).toContain('and the guardians of those under 18.');
  expect(line).not.toContain('Your coaches and your guardians');
  expect(screen.queryByRole('heading', { name: 'Your program' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Program' })).toBeNull();
});

test('a parent, who has no athlete record, keeps the program picker their card shows', async () => {
  const line = await open(false, {});
  expect(line).toContain('The only other person who can take it down is a gym administrator.');
  expect(screen.getByRole('group', { name: 'Program' })).toBeInTheDocument();
});

test.each([['null', null], ['missing', undefined]])(
  'when the account kind is %s, no line says who sees it or takes it down',
  async (_name, value) => {
    const line = await open(value, null);
    expect(line.trim()).toBe('What the gym calls you. You can remove your own ring name with Clear it.');
  },
);
