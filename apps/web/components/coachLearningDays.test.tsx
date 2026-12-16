/**
 * @jest-environment jsdom
 */

// READY-1 (CAP-J-013): the coach section renders the route's answer day by
// day, keeps each check-in item on its own line, never says ready/readiness,
// and keeps a refusal and a failed read apart from "nothing recorded".

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import CoachLearningDays, { LEARNING_DAYS_NONE, LEARNING_DAYS_TRUNCATED } from './CoachLearningDays';

const PAYLOAD = {
  from: '2026-09-09',
  to: '2026-09-22',
  check_ins: [{
    checked_in_on: '2026-09-22', sleep_hours: 7.5, energy: null, soreness: null, focus: 4, motivation: null,
    mood: 2, hydration: null, mental_clarity: null, stress: 4, nutrition_compliance: null, fatigue: null,
  }],
  attempts: [{
    attempted_at: '2026-09-22T22:42:00.000Z', metric_kind: 'reps', direction: 'at_least', context_type: 'open_floor',
    target_value: '10', achieved_value: '8', made: false, review_state: 'disputed', corrected_target_value: null,
    corrected_achieved_value: null, corrected_made: null, partly_done: false,
  }],
  attempts_truncated: false,
  independent: [{ performed_on: '2026-09-20', drill_name: 'Slip line', marked_by_name: 'Coach Sam' }],
};

function mockFetch(status: number, body: unknown) {
  global.fetch = jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })) as unknown as typeof fetch;
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

test('renders each day, each answer on its own line, beside what was recorded for learning', async () => {
  mockFetch(200, PAYLOAD);
  const { container } = render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText('How focused do you feel? 4 of 5 — Sharp');
  expect(screen.getByText('How is your mood? 2 of 5 — Low')).toBeTruthy();
  expect(screen.getByText('How stressed do you feel? 4 of 5 — Stressed')).toBeTruthy();
  expect(screen.getByText('Sleep: 7.5 hours')).toBeTruthy();
  expect(screen.getByText(/^Not reported: Energy, Soreness/)).toBeTruthy();
  expect(screen.getByText(/^8 reps \/ target 10 reps — missed · open floor/)).toBeTruthy();
  expect(screen.getByText('Coach disputed this attempt.')).toBeTruthy();
  expect(screen.getByText('Did Slip line on their own for the first time · marked by Coach Sam')).toBeTruthy();
  expect(screen.getAllByText('No check-in recorded this day.')).toHaveLength(1);
  expect(screen.queryAllByText('Nothing recorded for learning this day.')).toHaveLength(0);
  expect(screen.queryByText(LEARNING_DAYS_TRUNCATED)).toBeNull();

  const text = container.textContent ?? '';
  expect(text).not.toMatch(/\bready\b|readiness|score|average|because/i);
  expect(text).not.toMatch(/GREEN|YELLOW|\bRED\b/);
  // The only causal word is in the one same-day sentence, which denies it.
  expect(text.match(/predicts/g)).toHaveLength(1);
  expect(text).toContain('They were recorded the same day; nothing here says one caused or predicts the other.');
  expect(global.fetch).toHaveBeenCalledWith(
    expect.stringContaining('/api/pilot/coach/learning-days?athlete_id=ath-1'),
    expect.objectContaining({ method: 'GET', credentials: 'include' }),
  );
});

test('an empty window says so; a cut-short read says so', async () => {
  mockFetch(200, { ...PAYLOAD, check_ins: [], attempts: [], independent: [] });
  render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText(LEARNING_DAYS_NONE);
  cleanup();

  mockFetch(200, { ...PAYLOAD, attempts_truncated: true });
  render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText(LEARNING_DAYS_TRUNCATED);
});

test('a check-in answer that is missing or not a number is an unreadable read, never "Not reported"', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const { stress: _omitted, ...withoutStress } = PAYLOAD.check_ins[0];
  void _omitted;
  mockFetch(200, { ...PAYLOAD, check_ins: [withoutStress] });
  render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText(/not a statement that nothing is recorded/);
  expect(screen.queryByText(/Not reported/)).toBeNull();
});

test('a refusal and a failed read keep their own sentences, never "nothing recorded"', async () => {
  mockFetch(403, { error: 'Forbidden' });
  render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText(/You don’t have access to this athlete’s records/);
  expect(screen.queryByText(LEARNING_DAYS_NONE)).toBeNull();
  cleanup();

  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockFetch(500, {});
  render(<CoachLearningDays athleteId="ath-1" athleteName="Sam" />);
  await screen.findByText(/not a statement that nothing is recorded/);
  expect(screen.queryByText(LEARNING_DAYS_NONE)).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: /Try loading/ })).toBeTruthy());
});
