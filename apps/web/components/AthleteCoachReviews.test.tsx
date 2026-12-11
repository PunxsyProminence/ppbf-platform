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

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { AthleteCoachReviews } from './AthleteCoachReviews';

type Answer = { status: number; body: unknown };
let answers: Record<string, Answer>;
let urls: string[];

beforeEach(() => {
  window.localStorage.clear();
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
  render(<AthleteCoachReviews athleteId="ath-1" sessions={[{ sessionId: 's1', label: 'Dec 1' }]} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).toContain('Good footwork today.');
  expect(text()).not.toContain('coach_id');
  expect(urls).toHaveLength(1);
  expect(urls[0]).toContain('/api/pilot/coach-reviews/list?session_id=s1');
  expect(urls.some((u) => u.includes('coach-reviews/get'))).toBe(false);
});

test('a session with no review draws nothing', async () => {
  answers.s1 = { status: 200, body: { items: [] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={[{ sessionId: 's1' }]} />);
  await waitFor(() => expect(urls).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 0));
  expect(text()).not.toContain('Coach Reviews');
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
  render(<AthleteCoachReviews athleteId="ath-1" sessions={[{ sessionId: 's1', label: 'Dec 1' }]} />);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('could not be loaded'));
  expect(text()).not.toMatch(/no (coach )?reviews/i);
});

test('one session failing does not hide another\'s review', async () => {
  answers.s1 = { status: 500, body: {} };
  answers.s2 = { status: 200, body: { items: [row({ review_id: 'r2', session_id: 's2' })] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={[{ sessionId: 's1' }, { sessionId: 's2' }]} />);
  await waitFor(() => expect(text()).toContain('Good footwork today.'));
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('the athlete workspace mounts the reviews under Your Last Sessions', () => {
  const source = readFileSync(join(__dirname, 'AthleteWorkspace.tsx'), 'utf8');
  expect(source).toContain("from './AthleteCoachReviews'");
  expect(source).toMatch(/<AthleteCoachReviews[\s\S]{0,200}completedSessions\.map/);
  expect(source).toMatch(/<AthleteCoachReviews\s+athleteId=\{backendAthleteId\}/);
});

// The New mark (PR b): per browser, per athlete, from created_at.
const SEEN = (id: string) => `ppbf:coach-reviews-seen:${id}`;
const one = [{ sessionId: 's1' }];

test('first time on a browser marks nothing and sets the point to the newest drawn', async () => {
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).not.toContain('New ·');
  await waitFor(() => expect(window.localStorage.getItem(SEEN('ath-1'))).toBe(String(Date.parse('2026-12-01T15:00:00Z'))));
});

test('a review newer than the point is marked New this time and not the next', async () => {
  window.localStorage.setItem(SEEN('ath-1'), String(Date.parse('2026-11-01T00:00:00Z')));
  answers.s1 = { status: 200, body: { items: [row({ review_id: 'old', created_at: '2026-10-01T00:00:00Z' }), row()] } };
  const first = render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('New ·'));
  expect(document.querySelectorAll('strong').length).toBe(1);
  await waitFor(() => expect(window.localStorage.getItem(SEEN('ath-1'))).toBe(String(Date.parse('2026-12-01T15:00:00Z'))));
  first.unmount();
  cleanup();
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).not.toContain('New ·');
});

test('with nothing to draw the first time, the first review to arrive later is New', async () => {
  answers.s1 = { status: 200, body: { items: [] } };
  const first = render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(window.localStorage.getItem(SEEN('ath-1'))).toBe('0'));
  first.unmount();
  cleanup();
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('New ·'));
});

test('two athletes on one browser do not share a point', async () => {
  window.localStorage.setItem(SEEN('ath-1'), String(Date.parse('2026-12-02T00:00:00Z')));
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-2" sessions={one} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).not.toContain('New ·');
  await waitFor(() => expect(window.localStorage.getItem(SEEN('ath-2'))).not.toBeNull());
  expect(window.localStorage.getItem(SEEN('ath-1'))).toBe(String(Date.parse('2026-12-02T00:00:00Z')));
});

test('storage that throws marks nothing and still draws the review', async () => {
  const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  expect(text()).not.toContain('New ·');
  get.mockRestore();
  set.mockRestore();
});

test('a failed read marks nothing and does not move the point', async () => {
  window.localStorage.setItem(SEEN('ath-1'), '5');
  answers.s1 = { status: 500, body: {} };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(text()).not.toContain('New ·');
  expect(window.localStorage.getItem(SEEN('ath-1'))).toBe('5');
});

test('a failed session holds the point back, so its older review is New when it loads later', async () => {
  window.localStorage.setItem(SEEN('ath-1'), String(Date.parse('2026-11-01T00:00:00Z')));
  answers.s1 = { status: 200, body: { items: [row({ review_id: 'late', created_at: '2026-12-05T00:00:00Z' })] } };
  answers.s2 = { status: 500, body: {} };
  const two = [{ sessionId: 's1' }, { sessionId: 's2' }];
  const first = render(<AthleteCoachReviews athleteId="ath-1" sessions={two} />);
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(window.localStorage.getItem(SEEN('ath-1'))).toBe(String(Date.parse('2026-11-01T00:00:00Z')));
  first.unmount();
  cleanup();
  answers.s2 = { status: 200, body: { items: [row({ review_id: 'older', session_id: 's2', coach_name: 'Coach Lee', created_at: '2026-12-02T00:00:00Z' })] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={two} />);
  await waitFor(() => expect(text()).toContain('Coach Lee'));
  expect(document.querySelectorAll('strong').length).toBe(2);
});

// COACHREVIEWS-2: every review reachable, and a new one appears after a return.
const many = (n: number) => Array.from({ length: n }, (_v, i) => ({ sessionId: `m${i + 1}`, label: `Day ${i + 1}` }));
const returnToTab = () => act(async () => { window.dispatchEvent(new Event('focus')); });

test('a review on the 7th session is reached with Show older reviews, 5 sessions at a time', async () => {
  answers.m7 = { status: 200, body: { items: [row({ review_id: 'r7', session_id: 'm7', coach_name: 'Coach Old' })] } };
  for (let i = 1; i <= 6; i += 1) answers[`m${i}`] = { status: 200, body: { items: [] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={many(7)} />);
  await waitFor(() => expect(urls).toHaveLength(5));
  expect(text()).not.toContain('Coach Old');
  fireEvent.click(screen.getByRole('button', { name: 'Show older reviews' }));
  await waitFor(() => expect(text()).toContain('Coach Old'));
  expect(urls.some((u) => u.endsWith('session_id=m7'))).toBe(true);
  expect(screen.queryByRole('button', { name: 'Show older reviews' })).toBeNull();
});

test('a press that finds nothing says so', async () => {
  for (let i = 1; i <= 7; i += 1) answers[`m${i}`] = { status: 200, body: { items: [] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={many(7)} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show older reviews' }));
  await waitFor(() => expect(text()).toContain('No reviews in the next older sessions.'));
});

test('a review that arrives while the screen is open appears after a return, marked New', async () => {
  window.localStorage.setItem(SEEN('ath-1'), String(Date.parse('2026-12-01T15:00:00Z')));
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(text()).toContain('Coach Dana'));
  answers.s1 = { status: 200, body: { items: [row(), row({ review_id: 'r2', coach_name: 'Coach Lee', created_at: '2026-12-09T10:00:00Z' })] } };
  await new Promise((r) => setTimeout(r, 1100));
  await returnToTab();
  await waitFor(() => expect(text()).toContain('Coach Lee'));
  expect(document.querySelectorAll('strong').length).toBe(1);
});

test('first time on a browser: a review that arrives after a return is still New', async () => {
  answers.s1 = { status: 200, body: { items: [row()] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={one} />);
  await waitFor(() => expect(window.localStorage.getItem(SEEN('ath-1'))).not.toBeNull());
  answers.s1 = { status: 200, body: { items: [row(), row({ review_id: 'r2', coach_name: 'Coach Lee', created_at: '2026-12-09T10:00:00Z' })] } };
  await new Promise((r) => setTimeout(r, 1100));
  await returnToTab();
  await waitFor(() => expect(text()).toContain('Coach Lee'));
  expect(text()).toContain('New ·');
  expect(document.querySelectorAll('strong').length).toBe(1);
});

test('a failed re-read shows the failed line for that session and keeps the other', async () => {
  answers.s1 = { status: 200, body: { items: [row()] } };
  answers.s2 = { status: 200, body: { items: [row({ review_id: 'r2', session_id: 's2', coach_name: 'Coach Lee' })] } };
  render(<AthleteCoachReviews athleteId="ath-1" sessions={[{ sessionId: 's1' }, { sessionId: 's2' }]} />);
  await waitFor(() => expect(text()).toContain('Coach Lee'));
  answers.s1 = { status: 500, body: {} };
  await new Promise((r) => setTimeout(r, 1100));
  await returnToTab();
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
  expect(text()).toContain('Coach Lee');
  // The review already drawn for the failed session stays on screen.
  expect(text()).toContain('Coach Dana');
  expect(text()).toContain('could not be refreshed');
});
