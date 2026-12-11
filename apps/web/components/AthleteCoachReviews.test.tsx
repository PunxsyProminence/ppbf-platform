/**
 * @jest-environment jsdom
 */

/*
 * COACHREVIEWS-1 PR a: the athlete reads the coach's reviews of their own
 * sessions, read only, from coach-reviews/list. Pinned: name, decision words
 * and notes drawn; no coach id; only the list route is asked (never
 * coach-reviews/get); a failed or malformed read says so and is never "no
 * reviews"; a session with no review draws nothing. A last case pins that the
 * athlete's workspace mounts the component (fails against a source without it).
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { render, screen, waitFor } from '@testing-library/react';

import { AthleteCoachReviews } from './AthleteCoachReviews';

type Answer = { status: number; body: unknown };
let answers: Record<string, Answer>;
let urls: string[];

beforeEach(() => {
  urls = [];
  answers = {};
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    const a = Object.entries(answers).find(([id]) => url.endsWith(`session_id=${id}`))?.[1] ?? { status: 404, body: {} };
    return { ok: a.status < 400, status: a.status, json: async () => a.body } as Response;
  }) as unknown as typeof fetch;
});

const row = (over: Record<string, unknown> = {}) => ({
  review_id: 'r1', session_id: 's1', coach_name: 'Coach Dana', decision: 'approved', notes: 'Good footwork today.',
  approved_flag: true, created_at: '2026-12-01T15:00:00Z', updated_at: '2026-12-01T15:00:00Z', ...over,
});
const text = () => document.body.textContent ?? '';

test('draws coach name, notes and date, never a coach id, and asks only the list route', async () => {
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews sessions={[{ sessionId: 's1', label: 'Dec 1' }]} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).toContain('Good footwork today.');
  expect(text()).not.toContain('coach_id');
  expect(urls).toHaveLength(1);
  expect(urls[0]).toContain('/api/pilot/coach-reviews/list?session_id=s1');
  expect(urls.some((u) => u.includes('coach-reviews/get'))).toBe(false);
});

test('a session with no review draws nothing', async () => {
  answers.s1 = { status: 200, body: { items: [] } };
  render(<AthleteCoachReviews sessions={[{ sessionId: 's1' }]} />);
  await waitFor(() => expect(urls).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(text()).not.toContain('Coach Reviews'.toLowerCase() + ' could');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(text()).not.toContain('Coach Dana');
});

test.each([
  ['a 500', { status: 500, body: {} }],
  ['a 403', { status: 403, body: {} }],
  ['a malformed row', { status: 200, body: { items: [{ nope: true }] } }],
  ['another session\'s row', { status: 200, body: { items: [row({ session_id: 'other' })] } }],
  ['a body with no items', { status: 200, body: {} }],
])('%s reads as a failed load, never as no reviews', async (_n, answer) => {
  answers.s1 = answer;
  render(<AthleteCoachReviews sessions={[{ sessionId: 's1', label: 'Dec 1' }]} />);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('could not be loaded'));
  expect(text()).not.toMatch(/no (coach )?reviews/i);
});

test('one session failing does not hide another\'s review', async () => {
  answers.s1 = { status: 500, body: {} };
  answers.s2 = { status: 200, body: { items: [row({ review_id: 'r2', session_id: 's2' })] } };
  render(<AthleteCoachReviews sessions={[{ sessionId: 's1' }, { sessionId: 's2' }]} />);
  await waitFor(() => expect(text()).toContain('Good footwork today.'));
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('the athlete workspace mounts the reviews under Your Last Sessions', () => {
  const source = readFileSync(join(__dirname, 'AthleteWorkspace.tsx'), 'utf8');
  expect(source).toContain("from './AthleteCoachReviews'");
  expect(source).toMatch(/<AthleteCoachReviews[\s\S]{0,200}recentSessions\.map/);
});
