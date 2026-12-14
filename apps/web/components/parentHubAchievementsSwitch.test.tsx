/**
 * @jest-environment jsdom
 */

/* SHOWOLDER-1: a guardian switching children never sees the first child's achievements under the second child's name. */

import { act, fireEvent, render, screen } from '@testing-library/react';

import ParentHub from './ParentHub';

const json = (body: unknown): Response => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

let releaseSecond: () => void;

beforeEach(() => {
  const secondHeld = new Promise<void>((resolve) => { releaseSecond = resolve; });
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, account_id: 'acct_parent_1' });
    if (url.includes('/api/pilot/athletes/list')) {
      return json({ items: [{ athlete_id: 'ath_1', full_name: 'First Child' }, { athlete_id: 'ath_2', full_name: 'Second Child' }] });
    }
    const athlete = new URL(url, 'http://localhost').searchParams.get('athlete_id');
    if (url.includes('/api/pilot/achievements/recognition')) {
      if (athlete === 'ath_2') await secondHeld;
      return json({ ok: true, items: [{ recognition_id: `r-${athlete}`, coach_display_name: 'Coach A', kind: 'effort', note: `Recognition for ${athlete}`, created_at: '2026-12-01T12:00:00.000Z' }] });
    }
    if (url.includes('/api/pilot/achievements/milestones')) {
      if (athlete === 'ath_2') await secondHeld;
      return json({ program: 'standard', completed_sessions: 3, items: [] });
    }
    if (url.includes('/api/pilot/achievements/mentorships')) return json({ items: [] });
    return json({ ok: true, items: [], announcements: [], classes: [], registrations: [], attendance: [] });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

it("the first child's achievements are gone the moment the second child is picked, before the new read lands", async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await act(async () => { render(<ParentHub />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Progress' })); });
  expect(await screen.findByText(/Recognition for ath_1/)).toBeTruthy();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Second Child' })); });
  expect(screen.queryByText(/Recognition for ath_1/)).toBeNull();
  expect(screen.queryByText(/First Child · /)).toBeNull();

  await act(async () => { releaseSecond(); });
  expect(await screen.findByText(/Recognition for ath_2/)).toBeTruthy();
  expect(screen.queryByText(/Recognition for ath_1/)).toBeNull();
  // The three panels beside each other have keys of their own: two children's panels never share one.
  expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([]);
  errors.mockRestore();
});
