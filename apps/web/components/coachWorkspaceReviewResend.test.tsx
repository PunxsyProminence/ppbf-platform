/**
 * @jest-environment jsdom
 */

// LOSTREPLY-1 (23B-F7): a coach review pressed again after a lost reply is the
// same review. The page keeps one review id per intended send: reused on a
// retry of the same session, decision and notes, new after a confirmed save
// or when what is being sent changes. (The server already treats a known
// review_id as the same review.)

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('./CoachFloorFocus', () => ({ __esModule: true, default: () => null }));
jest.mock('./CoachNeedsYouStrip', () => ({ __esModule: true, default: () => null }));

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

const HEALTHY_EMPTY = {
  ok: true, authenticated: true, account_id: 'acct_coach_1', items: [], queue: [], run: null,
  classes: [], goals: [], activities: [], marks: [], covered: [], announcements: [],
  painReports: [], barrierReports: [], escalations: [], windowDays: 14, truncated: false,
};
const ATHLETE = { athlete_id: 'ath_1', full_name: 'Test Athlete', gym_status: 'active' };
const SESSION = { session_id: 'sess_1', date: '2026-12-01', created_at: '2026-12-01T20:00:00.000Z', rpe: 5 };

jest.setTimeout(20000);

let clock = 1_000_000;
beforeEach(() => {
  clock = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => (clock += 1000));
});
afterEach(() => {
  jest.restoreAllMocks();
});

async function openReview(postAnswers: Array<'lost' | 'saved'>) {
  const reviewPosts: Array<Record<string, unknown>> = [];
  let call = 0;
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/coach-reviews') && init?.method === 'POST') {
      reviewPosts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      const answer = postAnswers[call] ?? 'saved';
      call += 1;
      if (answer === 'lost') throw new Error('network');
      return jsonResponse({ ok: true, review_id: 'x' });
    }
    if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
    if (url.includes('/api/pilot/sessions/list')) return jsonResponse({ items: [SESSION] });
    return jsonResponse(HEALTHY_EMPTY);
  }) as unknown as typeof fetch;
  await act(async () => { render(<CoachWorkspace />); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Athlete Reviews' })); });
  await act(async () => { fireEvent.change(await screen.findByLabelText('Athlete'), { target: { value: 'ath_1' } }); });
  await act(async () => { fireEvent.change(await screen.findByLabelText('Session'), { target: { value: 'sess_1' } }); });
  return reviewPosts;
}

const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Coach Review' })); });
const notes = (value: string) => fireEvent.change(screen.getByPlaceholderText('Review notes'), { target: { value } });

test('LOSTREPLY-1 a review pressed again after a lost reply keeps its review id', async () => {
  const posts = await openReview(['lost', 'saved']);
  notes('Good rounds.');
  await press();
  expect(mockSounds).toEqual([]);
  await press();
  expect(posts).toHaveLength(2);
  expect(posts[1].review_id).toBe(posts[0].review_id);
  expect(mockSounds).toEqual(['stamp']);
});

test('LOSTREPLY-1 a new review after a confirmed save gets a new review id', async () => {
  const posts = await openReview(['saved', 'saved']);
  notes('Good rounds.');
  await press();
  notes('Good rounds.');
  await press();
  expect(posts).toHaveLength(2);
  expect(posts[1].review_id).not.toBe(posts[0].review_id);
});

test('LOSTREPLY-1 changed notes after a lost reply are a different send with a new id', async () => {
  const posts = await openReview(['lost', 'saved']);
  notes('Good rounds.');
  await press();
  notes('Good rounds, work the jab.');
  await press();
  expect(posts[1].review_id).not.toBe(posts[0].review_id);
});
