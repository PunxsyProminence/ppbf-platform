/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import AthleteCheckInPanel, { CHECK_IN_YESTERDAY_LINE, type AthleteCheckInDraft, type AthleteCheckInRecord } from './AthleteCheckInPanel';
import { openMoreDetail, showShortQuestion, skipToAnswers } from '@/src/testing/checkInSteps';

// NUTRI-1 PR 2 (docs/current/NUTRI1_PLAN.md, sections 3 and 4.3): fatigue and
// the hours set aside for sleep are behind "+ Add more detail", optional, sent
// only when given, and read back as the athlete gave them. No new warning,
// band, target or default.

const FATIGUE_Q = 'How tired do you feel?';
const OPPORTUNITY_LABEL = 'How many hours did you have set aside for sleep?';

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

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
  });
}

const BARE: AthleteCheckInRecord = {
  check_in_id: 'ci-1', checked_in_on: '2026-12-16', energy: null, soreness: null, focus: null,
  sleep_hours: null, hydration: null, motivation: null, mental_clarity: null, stress: null,
  nutrition_compliance: null, mood: null, sleep_opportunity_hours: null, fatigue: null, note: '',
};

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('neither is on the short form; both are behind "+ Add more detail"', async () => {
  await renderPanel();
  for (const question of ['How much energy do you have?', 'How sore are you?', 'How is your mood?', 'How stressed do you feel?']) {
    showShortQuestion(question);
  }
  expect(screen.queryByText(FATIGUE_Q)).toBeNull();
  skipToAnswers();
  expect(screen.queryByText(FATIGUE_Q)).toBeNull();
  expect(screen.queryByLabelText(OPPORTUNITY_LABEL)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '+ Add more detail' }));
  ['Not tired', 'A little tired', 'Tired', 'Very tired', 'Exhausted'].forEach((anchor, index) => {
    expect(screen.getByRole('button', { name: `${FATIGUE_Q} ${index + 1}: ${anchor}` })).toHaveAttribute('aria-pressed', 'false');
  });
  // Blank to start: no prefilled hours, no target.
  expect(screen.getByLabelText(OPPORTUNITY_LABEL)).toHaveValue(null);
});

test('given answers are sent under their own names', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  openMoreDetail();
  fireEvent.click(screen.getByRole('button', { name: `${FATIGUE_Q} 4: Very tired` }));
  fireEvent.change(screen.getByLabelText(OPPORTUNITY_LABEL), { target: { value: '8.5' } });
  await save();
  expect(sentBody(fetchMock)).toEqual({ fatigue: 4, sleep_opportunity_hours: 8.5 });
});

test('skipping both sends neither: absent stays absent', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  openMoreDetail();
  fireEvent.click(screen.getByRole('button', { name: 'How much do you want to train today? 4: Want to' }));
  await save();
  const body = sentBody(fetchMock);
  expect(body).toEqual({ motivation: 4 });
  expect('fatigue' in body).toBe(false);
  expect('sleep_opportunity_hours' in body).toBe(false);
});

test('a saved check-in reads both back as given, with no derived words', async () => {
  await renderPanel({ ...BARE, sleep_opportunity_hours: 9, fatigue: 5 });
  expect(screen.getByText('Set aside for sleep: 9 hours')).toBeInTheDocument();
  expect(screen.getByText(`${FATIGUE_Q} Exhausted`)).toBeInTheDocument();
  expect(screen.queryByText(/that counts/)).toBeNull();
  expect(document.body.textContent ?? '').not.toMatch(/enough|target|too little|too few|recommended|warning|ready/i);
});

test('a saved check-in with neither shows neither, and a bare one still counts', async () => {
  await renderPanel(BARE);
  expect(screen.queryByText(/Set aside for sleep/)).toBeNull();
  expect(screen.queryByText(new RegExp(FATIGUE_Q))).toBeNull();
  expect(screen.getByText('You saved it without answering the questions — that counts.')).toBeInTheDocument();
});

test('a row read before the columns existed is shown without them, never as a number', async () => {
  const older: AthleteCheckInRecord = { ...BARE, energy: 3 };
  delete older.sleep_opportunity_hours;
  delete older.fatigue;
  await renderPanel(older);
  expect(screen.queryByText(/Set aside for sleep/)).toBeNull();
  expect(screen.queryByText(new RegExp(FATIGUE_Q))).toBeNull();
});

describe('the hours box keeps to the form\'s draft and day rules', () => {
  const draft = (over: Partial<AthleteCheckInDraft>): AthleteCheckInDraft => ({
    answers: {}, sleepHours: '', bodyMass: '', bodyMassUnit: 'lb', note: '', showExtended: true, ...over,
  });

  test('hours typed alone are a typed form: past the gym midnight they are cleared, said to be for yesterday, and not sent', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-10T17:00:00.000Z') });
    const fetchMock = installFetch();
    await renderPanel();
    openMoreDetail();
    fireEvent.change(screen.getByLabelText(OPPORTUNITY_LABEL), { target: { value: '9' } });
    jest.setSystemTime(new Date('2026-12-11T17:00:00.000Z'));
    await save();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
    openMoreDetail();
    expect(screen.getByLabelText(OPPORTUNITY_LABEL)).toHaveValue(null);
  });

  test('a held draft with only these hours comes back on the answers, with the hours, and is handed on', async () => {
    const onDraftChange = jest.fn();
    await act(async () => {
      render(
        <AthleteCheckInPanel
          today={null} recent={[]} loading={false} loadError="" onSaved={() => undefined}
          readDraft={() => draft({ sleepOpportunityHours: '8.5' })} onDraftChange={onDraftChange}
        />,
      );
    });
    expect(screen.queryAllByText(/of 4$/)).toHaveLength(0);
    expect(screen.getByLabelText(OPPORTUNITY_LABEL)).toHaveValue(8.5);
    expect(onDraftChange).toHaveBeenLastCalledWith(expect.objectContaining({ sleepOpportunityHours: '8.5' }));
  });

  test('a draft held from before this box existed still restores, with the box blank', async () => {
    const older = draft({ sleepHours: '7' });
    delete older.sleepOpportunityHours;
    await act(async () => {
      render(<AthleteCheckInPanel today={null} recent={[]} loading={false} loadError="" onSaved={() => undefined} readDraft={() => older} />);
    });
    expect(screen.getByLabelText('How many hours did you sleep?')).toHaveValue(7);
    expect(screen.getByLabelText(OPPORTUNITY_LABEL)).toHaveValue(null);
  });

  test('after a save the box is empty again', async () => {
    installFetch();
    await renderPanel();
    openMoreDetail();
    fireEvent.change(screen.getByLabelText(OPPORTUNITY_LABEL), { target: { value: '8' } });
    await save();
    openMoreDetail();
    expect(screen.getByLabelText(OPPORTUNITY_LABEL)).toHaveValue(null);
  });
});
