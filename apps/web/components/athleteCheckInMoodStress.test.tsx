/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import AthleteCheckInPanel, { type AthleteCheckInRecord } from './AthleteCheckInPanel';
import { answerShortQuestion, openMoreDetail, showShortQuestion, skipToAnswers } from '@/src/testing/checkInSteps';
import { LOOK_KEY } from './look/looks';

// Mood and stress on the short "How I feel today" form (Jason 2026-10-18,
// "Mood + stress (Rec.)"): asked without pressing "+ Add more detail", sent
// only when picked, and read back in the words the athlete picked. Since
// ARRIVAL-1 PR a the short questions come one at a time, and sleep moved
// behind "+ Add more detail" (the owner's "Yes, as mocked", 2026-12-15).

const MOOD_Q = 'How is your mood?';
const STRESS_Q = 'How stressed do you feel?';

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installFetch(): jest.Mock {
  const fetchMock = jest.fn(async () => jsonResponse({ item: { check_in_id: 'ci-1' }, already_checked_in: false }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function sentBody(fetchMock: jest.Mock): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[0] as [unknown, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

async function renderPanel(today: AthleteCheckInRecord | null = null) {
  await act(async () => {
    render(<AthleteCheckInPanel today={today} recent={[]} loading={false} loadError="" onSaved={() => undefined} />);
  });
}

async function submit() {
  skipToAnswers();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
  });
}

afterEach(() => jest.restoreAllMocks());

test('mood and stress are on the short form, before "+ Add more detail"', async () => {
  await renderPanel();
  for (const [question, anchors] of [
    [MOOD_Q, ['Really down', 'Low', 'Okay', 'Good', 'Great']],
    [STRESS_Q, ['Not stressed', 'A little', 'Some', 'Stressed', 'Very stressed']],
  ] as const) {
    showShortQuestion(question);
    anchors.forEach((anchor, index) => {
      expect(screen.getByRole('button', { name: `${question} ${index + 1}: ${anchor}` })).toHaveAttribute('aria-pressed', 'false');
    });
  }
  skipToAnswers();
  expect(screen.getByRole('button', { name: '+ Add more detail' })).toHaveAttribute('aria-expanded', 'false');
  // Still behind "+ Add more detail".
  expect(screen.queryByText('How focused do you feel?')).toBeNull();
});

test.each([['old', 4], ['try', 5]])('?look=%s: the short form is energy, soreness, mood, stress, one at a time, and in the new look sleep; motivation is behind "+ Add more detail"', async (look, count) => {
  window.localStorage.setItem(LOOK_KEY, String(look));
  await renderPanel();
  window.localStorage.removeItem(LOOK_KEY);
  const shortForm: (string | null | undefined)[] = [];
  for (let step = 1; step <= count; step += 1) {
    const groups = screen.getAllByRole('group');
    expect(groups).toHaveLength(1);
    expect(screen.getByText(`${step} of ${count}`)).toBeInTheDocument();
    shortForm.push(groups[0].querySelector('legend')?.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  }
  expect(shortForm).toEqual(['How much energy do you have?', 'How sore are you?', MOOD_Q, STRESS_Q, ...(count === 5 ? ['How many hours did you sleep?'] : [])]);
  expect(screen.queryByLabelText('How many hours did you sleep?')).toBeNull();
  expect(screen.queryByText('How much do you want to train today?')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '+ Add more detail' }));
  expect(screen.queryAllByLabelText('How many hours did you sleep?')).toHaveLength(count === 4 ? 1 : 0);
  expect(screen.getByText('How much do you want to train today?')).toBeInTheDocument();
});

test('a motivation answer given in the detail is still sent under its own name', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  openMoreDetail();
  fireEvent.click(screen.getByRole('button', { name: 'How much do you want to train today? 4: Want to' }));
  await submit();
  expect(sentBody(fetchMock)).toEqual({ motivation: 4 });
});

test('picked answers are sent under their own names; skipped ones are not sent at all', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  answerShortQuestion(MOOD_Q, 4);
  await submit();
  expect(sentBody(fetchMock)).toEqual({ mood: 4 });

  fetchMock.mockClear();
  answerShortQuestion(STRESS_Q, 2);
  await submit();
  // The form is empty after a save (ATHWS-1, 3B-F4): the earlier mood answer
  // is not sent again with the next save.
  expect(sentBody(fetchMock)).toEqual({ stress: 2 });
});

test('a saved check-in reads mood back in the words picked', async () => {
  const stored: AthleteCheckInRecord = {
    check_in_id: 'ci-1', checked_in_on: '2026-10-17', energy: null, soreness: null, focus: null,
    sleep_hours: null, hydration: null, motivation: null, mental_clarity: null, stress: null,
    nutrition_compliance: null, mood: 2, note: '',
  };
  await renderPanel(stored);
  expect(screen.getByText(`${MOOD_Q} Low`)).toBeInTheDocument();
});
