/**
 * @jest-environment jsdom
 */

// The server picks a new goal's id (A-013): the athlete page sends none, and a
// progress report on the new card names the id that came back.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteWorkspace from './AthleteWorkspace';

const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

beforeEach(() => {
  posts.length = 0;
  Element.prototype.scrollIntoView = jest.fn();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response;
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push({ url, body: JSON.parse(init.body) });
    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, athlete_id: 'ath_test' });
    if (url.endsWith('/api/pilot/goals')) return json({ ok: true, goal_id: 'server-picked-goal-id' });
    if (url.includes('/api/pilot/goals/active-count')) return json({ own_words_active: 0, own_words_total: 0 });
    if (url.includes('/api/pilot/announcements/get')) return json({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/drill-library')) return json({ drills: [] });
    if (url.includes('/api/pilot/athlete/check-in')) return json({ today: null, recent: [] });
    return json({ items: [] });
  }) as unknown as typeof fetch;
});

const sent = (suffix: string) => posts.filter((post) => post.url.endsWith(suffix)).map((post) => post.body);

test('creating a goal sends no id, and reporting progress on it names the server id', async () => {
  render(<AthleteWorkspace />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
  fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
  fireEvent.click(await screen.findByRole('button', { name: '+ New SMART Goal' }));
  fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab' } });
  fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
  fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Goal' }));

  const report = await screen.findByRole('combobox', { name: 'Report progress for Land the jab' });
  expect(sent('/api/pilot/goals')).toHaveLength(1);
  expect(sent('/api/pilot/goals')[0]).not.toHaveProperty('goal_id');

  fireEvent.change(report, { target: { value: '30' } });
  await waitFor(() => expect(sent('/api/pilot/goals/update')).toHaveLength(1));
  expect(sent('/api/pilot/goals/update')[0]).toMatchObject({ goal_id: 'server-picked-goal-id', progress_percent: 30 });
});
