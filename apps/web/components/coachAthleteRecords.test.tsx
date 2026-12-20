/**
 * @jest-environment jsdom
 */

// Map items 20 and 10: the sleep trend (shared by athlete and coach views)
// and the coach's per-athlete bout history. fetch is faked per URL; the
// components are real.

import { render, screen, waitFor, fireEvent } from '@testing-library/react';

import { CoachAfterTraining, CoachAthleteHistory, CoachBoutHistory, CoachSleepTrend, boutOutcomeText, type BoutHistoryItem } from './CoachAthleteRecords';
import AthleteCheckInPanel from './AthleteCheckInPanel';
import { skipToAnswers } from '@/src/testing/checkInSteps';
import SleepTrend, { sleepBarPercent } from './SleepTrend';

const fetchMock = jest.fn();

beforeEach(() => {
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  fetchMock.mockReset();
  jest.restoreAllMocks();
});

function respond(status: number, body: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
}

describe('SleepTrend', () => {
  test('shows each day and its hours, newest first, and a skipped night as not answered', () => {
    render(
      <SleepTrend
        heading="Your sleep on recent check-ins"
        items={[
          { checked_in_on: '2026-09-22', sleep_hours: 7.5 },
          { checked_in_on: '2026-09-21', sleep_hours: null },
        ]}
      />,
    );
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toEqual(['Sep 22, 20267.5 hours', 'Sep 21, 2026not answered']);
  });

  test('adds no average, rating or advice', () => {
    const { container } = render(
      <SleepTrend heading="Sleep" items={[{ checked_in_on: '2026-09-22', sleep_hours: 5 }, { checked_in_on: '2026-09-21', sleep_hours: 9 }]} />,
    );
    expect(container.textContent).not.toMatch(/average|mean|good|poor|should|recommend|target|7 hours/i);
  });

  test('empty history says so', () => {
    render(<SleepTrend heading="Sleep" items={[]} />);
    expect(screen.getByText('No check-ins recorded yet.')).toBeTruthy();
  });

  test('the bar is a clamped visual length only', () => {
    expect(sleepBarPercent(0)).toBe(0);
    expect(sleepBarPercent(6)).toBe(50);
    expect(sleepBarPercent(20)).toBe(100);
  });
});

describe('CoachSleepTrend', () => {
  test('reads the sleep-trend route for the selected athlete and draws it', async () => {
    fetchMock.mockImplementation(() => respond(200, { items: [{ checked_in_on: '2026-09-22', sleep_hours: 8 }] }));
    render(<CoachSleepTrend athleteId="ath 1" athleteName="Marisol" />);

    expect(await screen.findByText('8 hours')).toBeTruthy();
    expect(screen.getByText('Sleep on recent check-ins: Marisol')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toContain('/api/pilot/coach/athlete-sleep-trend?athlete_id=ath%201');
  });

  test('a 403 is a no-access sentence, never "no check-ins"', async () => {
    fetchMock.mockImplementation(() => respond(403, { error: 'Forbidden' }));
    render(<CoachSleepTrend athleteId="ath-1" athleteName="Marisol" />);

    expect(await screen.findByText(/don’t have access/)).toBeTruthy();
    expect(screen.queryByText('No check-ins recorded yet.')).toBeNull();
  });
});

const LOSS: BoutHistoryItem = {
  entry_id: 'e-1', competition_name: 'Golden Gloves Regional', competition_date: '2026-09-01',
  competition_status: 'completed', location: 'Altoona', sanctioning_body: 'USA Boxing',
  result: 'lost', lesson_note: 'dropped the right hand',
};

describe('CoachBoutHistory', () => {
  test('lists each bout with outcome and lesson note', async () => {
    fetchMock.mockImplementation(() => respond(200, {
      items: [
        { ...LOSS, entry_id: 'e-2', competition_name: 'Winter Classic', competition_date: '2026-12-01', competition_status: 'planned', result: null, lesson_note: '', location: '', sanctioning_body: '' },
        LOSS,
      ],
    }));
    render(<CoachBoutHistory athleteId="ath-1" athleteName="Marisol" />);

    expect(await screen.findByText('Lesson: dropped the right hand')).toBeTruthy();
    expect(screen.getByText('Bout History: Marisol')).toBeTruthy();
    expect(screen.getByText('Sep 1, 2026 · Golden Gloves Regional · Altoona · USA Boxing')).toBeTruthy();
    expect(screen.getByText('Lost')).toBeTruthy();
    expect(screen.getByText('Entered, not yet fought')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toContain('/api/pilot/coach/athlete-competition-history?athlete_id=ath-1');
  });

  test('no entries says so; a failed read says it failed and can retry', async () => {
    fetchMock.mockImplementationOnce(() => respond(200, { items: [] }));
    const { unmount } = render(<CoachBoutHistory athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText('No competition entries recorded for this athlete.')).toBeTruthy();
    unmount();

    fetchMock.mockImplementationOnce(() => respond(500, {})).mockImplementationOnce(() => respond(200, { items: [LOSS] }));
    render(<CoachBoutHistory athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText('No competition entries recorded for this athlete.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try loading the bout history again' }));
    await waitFor(() => expect(screen.getByText('Lost')).toBeTruthy());
  });

  test('outcome wording for every result and for unresolved entries', () => {
    expect(['won', 'lost', 'draw', 'no_contest'].map((result) => boutOutcomeText({ ...LOSS, result } as BoutHistoryItem)))
      .toEqual(['Won', 'Lost', 'Draw', 'No contest']);
    expect(boutOutcomeText({ ...LOSS, result: null, competition_status: 'cancelled' })).toBe('Competition cancelled');
    expect(boutOutcomeText({ ...LOSS, result: null, competition_status: 'completed' })).toBe('No result recorded');
  });
});

describe('CoachAfterTraining', () => {
  const ROUTE = '/api/pilot/coach/athlete-session-logs?athlete_id=';
  const EMPTY = 'No after-training entries recorded for this athlete.';
  const MORE = 'Older entries are not shown here.';
  const SESSION = {
    session_id: 'session-1',
    session_date: '2026-09-22',
    session_quality: 3,
    first_technical_failure: '  Lost balance\non exit  ',
    next_training_adjustment: 'Reset stance\nbetween rounds',
    created_at: '2026-09-22T18:00:00Z',
    updated_at: '2026-09-22T18:00:00Z',
  };

  function queueResponse(status: number, body: unknown) {
    fetchMock.mockImplementationOnce((url: string) => {
      if (!url.includes(ROUTE)) throw new Error(`Unexpected URL: ${url}`);
      return respond(status, body);
    });
  }

  test('lists entries in route order, preserves stored text and reports nulls and blanks', async () => {
    queueResponse(200, {
      logs: [
        SESSION,
        {
          ...SESSION,
          session_id: 'session-2',
          session_date: '2026-09-21',
          session_quality: null,
          first_technical_failure: null,
          next_training_adjustment: null,
        },
        {
          ...SESSION,
          session_id: 'session-3',
          session_date: '2026-09-20',
          session_quality: 5,
          first_technical_failure: '',
          next_training_adjustment: ' \t\n ',
        },
      ],
      more: false,
    });

    const { container } = render(<CoachAfterTraining athleteId="ath 1" athleteName="Marisol" />);
    expect(await screen.findByText('Session quality: 3 of 5')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'After Training: Marisol' })).toBeTruthy();

    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Sep 22, 2026Session quality: 3 of 5First technical failure:   Lost balance\non exit  Next training adjustment: Reset stance\nbetween rounds',
      'Sep 21, 2026Session quality: Not reportedFirst technical failure: Not reportedNext training adjustment: Not reported',
      'Sep 20, 2026Session quality: 5 of 5First technical failure: Not reportedNext training adjustment: Not reported',
    ]);

    expect(rows[0].querySelectorAll('.whitespace-pre-wrap')).toHaveLength(2);
    expect(screen.queryByText(MORE)).toBeNull();
    expect(container.textContent).not.toMatch(/average|mean|trend|good|poor|should|recommend|ready/i);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`${ROUTE}ath%201`),
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    );
  });

  test('an empty log says no entries are recorded', async () => {
    queueResponse(200, { logs: [], more: false });
    render(<CoachAfterTraining athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByText(MORE)).toBeNull();
  });

  test('shows the older-entries note after the list when more is true', async () => {
    queueResponse(200, { logs: [SESSION], more: true });
    render(<CoachAfterTraining athleteId="ath-1" athleteName="Marisol" />);
    const note = await screen.findByText(MORE);
    expect(screen.getByRole('list').nextElementSibling).toBe(note);
  });

  test('a 403 shows the no-access sentence, never an empty log', async () => {
    queueResponse(403, { error: 'Forbidden' });
    render(<CoachAfterTraining athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText(
      'You don’t have access to this athlete’s records. They are shown to the coaches and organization admins of the athlete’s own gym.',
    )).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  test('a failed read shows the retry and retry refetches the same athlete', async () => {
    queueResponse(500, {});
    queueResponse(200, { logs: [SESSION], more: false });
    render(<CoachAfterTraining athleteId="ath-1" athleteName="Marisol" />);

    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try loading the after-training log again' }));
    expect(await screen.findByText('Session quality: 3 of 5')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining(`${ROUTE}ath-1`),
      expect.stringContaining(`${ROUTE}ath-1`),
    ]);
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try loading the after-training log again' })).toBeNull();
  });

  test('switching athletes hides the previous log and aborts its request', async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith(`${ROUTE}ath-1`)) return respond(200, { logs: [SESSION], more: false });
      if (url.endsWith(`${ROUTE}ath-2`)) return new Promise(() => {});
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { rerender } = render(<CoachAfterTraining athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText('Session quality: 3 of 5')).toBeTruthy();

    const firstSignal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    rerender(<CoachAfterTraining athleteId="ath-2" athleteName="Dev" />);

    expect(firstSignal.aborted).toBe(true);
    expect(screen.getByRole('heading', { name: 'After Training: Dev' })).toBeTruthy();
    expect(screen.getByText('Loading the after-training log...')).toBeTruthy();
    expect(screen.queryByText('Session quality: 3 of 5')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    expect(fetchMock.mock.calls[1][0]).toContain(`${ROUTE}ath-2`);
  });
});

describe('CoachAthleteHistory', () => {
  test('draws the sleep trend, the bout history and the bout records for the one athlete', async () => {
    fetchMock.mockImplementation((url: string) => respond(200,
      url.includes('athlete-session-logs') ? { logs: [], more: false } :
      url.includes('bout-records') ? { ok: true, bouts: [] } : {
      items: url.includes('athlete-sleep-trend') ? [{ checked_in_on: '2026-09-22', sleep_hours: 6 }] : [LOSS],
    }));
    render(<CoachAthleteHistory athleteId="ath-1" athleteName="Marisol" />);

    expect(await screen.findByText('6 hours')).toBeTruthy();
    expect(await screen.findByText('No after-training entries recorded for this athlete.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'After Training: Marisol' })).toBeTruthy();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContainEqual(
      expect.stringContaining('/api/pilot/coach/athlete-session-logs?athlete_id=ath-1'),
    );
    expect(await screen.findByText('Lost')).toBeTruthy();
    expect(await screen.findByText('No bout recorded for this athlete.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Sleep Trend' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Bout History: Marisol' })).toBeTruthy();
    expect(fetchMock.mock.calls.map(([url]) => String(url)).every((url) => url.endsWith('athlete_id=ath-1') || url.endsWith('/api/pilot/nutrition-information'))).toBe(true);
  });

  test('mounts the bout records for the same athlete (P8, BB2-9a)', async () => {
    fetchMock.mockImplementation((url: string) => respond(200,
      url.includes('athlete-session-logs') ? { logs: [], more: false } :
      url.includes('bout-records') ? { ok: true, bouts: [] } : { items: [] },
    ));
    render(<CoachAthleteHistory athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText('No bout recorded for this athlete.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Bout Records: Marisol' })).toBeTruthy();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContainEqual(expect.stringContaining('/api/pilot/coach/bout-records?athlete_id=ath-1'));
  });

  test("another athlete never shows the first one's bout records answer", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('bout-records?athlete_id=ath-2')) return new Promise(() => {});
      if (url.includes('bout-records')) return respond(403, { error: 'Forbidden' });
      if (url.includes('athlete-session-logs')) return respond(200, { logs: [], more: false });
      return respond(200, { items: [] });
    });
    const { rerender } = render(<CoachAthleteHistory athleteId="ath-1" athleteName="Marisol" />);
    expect(await screen.findByText(/athlete’s bout records/)).toBeTruthy();
    rerender(<CoachAthleteHistory athleteId="ath-2" athleteName="Dev" />);
    expect(screen.queryByText(/athlete’s bout records/)).toBeNull();
    expect(screen.getByText('Loading the bout records…')).toBeTruthy();
  });
});

describe('AthleteCheckInPanel sleep trend', () => {
  const record = (day: string, hours: number | null) => ({
    organization_id: 'org-1', check_in_id: `ci-${day}`, athlete_id: 'ath-1', checked_in_on: day,
    energy: null, soreness: null, focus: null, sleep_hours: hours, hydration: null, motivation: null,
    mental_clarity: null, stress: null, nutrition_compliance: null, note: '', created_at: `${day}T12:00:00Z`,
  });

  test('shows the athlete their own trend before they have checked in today', () => {
    render(
      <AthleteCheckInPanel
        today={null}
        recent={[record('2026-09-21', 6.5), record('2026-09-20', null)] as never}
        loading={false}
        loadError={null}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByText('Your sleep on recent days')).toBeTruthy();
    skipToAnswers();
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeTruthy();
    expect(screen.getByText('6.5 hours')).toBeTruthy();
    expect(screen.getByText('not answered')).toBeTruthy();
  });

  test('and after they have checked in', () => {
    const today = record('2026-09-22', 8);
    render(
      <AthleteCheckInPanel
        today={today as never}
        recent={[today, record('2026-09-21', 6.5)] as never}
        loading={false}
        loadError={null}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByText('Your sleep on recent days')).toBeTruthy();
    expect(screen.getByText('8 hours')).toBeTruthy();
  });

  test('no history, no trend', () => {
    render(<AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => {}} />);
    expect(screen.queryByText('Your sleep on recent days')).toBeNull();
  });
});
