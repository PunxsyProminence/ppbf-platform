/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import AthleteCheckInPanel from './AthleteCheckInPanel';
import { openMoreDetail, skipToAnswers } from '@/src/testing/checkInSteps';

// Optional body mass on the athlete's check-in form (elite-boxing item 5).
// Blank is not sent; a number goes with the chosen unit.

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 400, json: async () => body } as unknown as Response;
}

function installFetch(saved = true, failed = false): jest.Mock {
  const fetchMock = jest.fn(async () => jsonResponse({
    item: { check_in_id: 'ci-1' },
    already_checked_in: false,
    body_mass_saved: saved,
    body_mass_failed: failed,
  }));
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function sentBody(fetchMock: jest.Mock): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[0] as [unknown, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

async function renderPanel() {
  await act(async () => {
    render(<AthleteCheckInPanel today={null} recent={[]} loading={false} loadError="" onSaved={() => undefined} />);
  });
}

async function submit() {
  skipToAnswers();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
  });
}

afterEach(() => jest.restoreAllMocks());

test('left blank, no body mass is sent', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  await submit();

  expect(sentBody(fetchMock)).not.toHaveProperty('body_mass');
  expect(sentBody(fetchMock)).not.toHaveProperty('body_mass_unit');
});

test('a weight goes in pounds by default', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  openMoreDetail();
  fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '152.4' } });
  await submit();

  expect(sentBody(fetchMock)).toMatchObject({ body_mass: 152.4, body_mass_unit: 'lb' });
});

test('kilograms can be chosen', async () => {
  const fetchMock = installFetch();
  await renderPanel();
  openMoreDetail();
  fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '69' } });
  fireEvent.change(screen.getByLabelText('Body mass unit'), { target: { value: 'kg' } });
  await submit();

  expect(sentBody(fetchMock)).toMatchObject({ body_mass: 69, body_mass_unit: 'kg' });
});

function savedRecord() {
  return {
    check_in_id: 'ci-1', athlete_id: 'ath-1', organization_id: 'org-1', checked_in_on: '2026-10-04',
    energy: null, soreness: null, focus: null, sleep_hours: null, hydration: null, motivation: null,
    mental_clarity: null, stress: null, nutrition_compliance: null, note: '', created_at: '2026-10-04T17:00:00.000Z',
  };
}

test.each([
  [true, false, 'Body mass saved: 152.4 lb.'],
  [false, false, 'Your body mass was not saved -- one is already stored for today. Tell a coach if it is wrong.'],
  [false, true, 'Your check-in is saved. Your body mass did not save. You can add it below.'],
])('after saving (stored: %s, failed: %s) the athlete is told what happened to the weight', async (saved, failed, sentence) => {
  installFetch(saved, failed);
  const { rerender } = render(
    <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />,
  );
  openMoreDetail();
  fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '152.4' } });
  await submit();
  rerender(
    <AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />,
  );
  expect(screen.getByRole('status').textContent).toBe(sentence);
});

describe('correcting a mistyped weight after check-in (Jason 2026-10-04, "Athlete or their coach")', () => {
  const entry = (observationId: string, pounds: number) => ({
    observation_id: observationId, kilograms: 0, pounds, observed_at: '2026-10-04T17:00:00.000Z',
  });
  const read = (latest: ReturnType<typeof entry>, entries = [latest]) => ({ body_mass: { latest, correctable_entries: entries } });

  async function renderCheckedIn() {
    const { rerender } = render(
      <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />,
    );
    openMoreDetail();
    fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '15.2' } });
    await submit();
    await act(async () => {
      rerender(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
  }

  test('shows the latest weight, sends the correction for that entry, and drops the stale "saved" sentence', async () => {
    const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/pilot/athlete/check-in')) {
        return jsonResponse({ item: { check_in_id: 'ci-1' }, body_mass_saved: true, body_mass_failed: false });
      }
      return init?.method === 'POST'
        ? jsonResponse({ corrected: {}, body_mass: read(entry('obs-fixed', 152.4)).body_mass })
        : jsonResponse(read(entry('obs-typo', 15.2)));
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await renderCheckedIn();

    expect(screen.getByText('Body mass saved: 15.2 lb.')).toBeTruthy();
    const block = await screen.findByTestId('own-body-mass');
    expect(block.textContent).toContain('Your latest body mass: 15.2 lb');
    fireEvent.click(screen.getByRole('button', { name: /^Correct the 15.2 lb entry/ }));
    fireEvent.change(screen.getByLabelText('Correct weight'), { target: { value: '152.4' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    });

    const post = fetchMock.mock.calls.find(([input, init]) => String(input).endsWith('/api/pilot/athlete/check-in/body-mass')
      && (init as RequestInit | undefined)?.method === 'POST');
    expect(JSON.parse(String((post?.[1] as RequestInit).body))).toEqual({
      observation_id: 'obs-typo', body_mass: 152.4, body_mass_unit: 'lb',
    });
    expect(screen.getByTestId('own-body-mass').textContent).toContain('Your latest body mass: 152.4 lb');
    expect(screen.getByTestId('own-body-mass').textContent).toContain('The earlier entry stays on record.');
    expect(screen.queryByText('Body mass saved: 15.2 lb.')).toBeNull();
  });

  test('a refusal is shown and the latest weight is left alone', async () => {
    global.fetch = jest.fn(async (_input: unknown, init?: RequestInit) => (init?.method === 'POST'
      ? jsonResponse({ error: 'Only body mass entries from the last 8 days can be corrected.' }, false)
      : jsonResponse(read(entry('obs-typo', 15.2))))) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });

    await screen.findByTestId('own-body-mass');
    fireEvent.click(screen.getByRole('button', { name: /^Correct the 15.2 lb entry/ }));
    fireEvent.change(screen.getByLabelText('Correct weight'), { target: { value: '152.4' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    });

    expect(screen.getByTestId('own-body-mass').textContent).toContain('Your latest body mass: 15.2 lb');
    expect(screen.getByTestId('own-body-mass').textContent).toContain('Only body mass entries from the last 8 days can be corrected.');
  });

  test('nothing in the correction window: no "Correct"', async () => {
    global.fetch = jest.fn(async () => jsonResponse({ body_mass: { latest: entry('obs-old', 150), correctable_entries: [] } })) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });

    await screen.findByTestId('own-body-mass');
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
  });
});

test('two presses of Check in in the same tick send one check-in (#1529)', async () => {
  let finish: ((value: Response) => void) | null = null;
  const fetchMock = jest.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
  global.fetch = fetchMock as unknown as typeof fetch;
  await renderPanel();

  skipToAnswers();
  const button = screen.getByRole('button', { name: /save how i feel/i });
  await act(async () => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  await act(async () => {
    finish?.(jsonResponse({ item: { check_in_id: 'ci-1' }, already_checked_in: false }));
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// The check-in answer is a gym-day string from the server ("2026-10-12"). The
// athlete read it back in computer form; a person writes October 12.
test('the check-in day reads as a date, in the confirmation and in the recent list', () => {
  const record = { ...savedRecord(), checked_in_on: '2026-10-12' };
  const earlier = { ...savedRecord(), check_in_id: 'ci-0', checked_in_on: '2026-10-11' };
  render(
    <AthleteCheckInPanel today={record as never} recent={[record, earlier] as never} loading={false} loadError={null} onSaved={() => undefined} />,
  );

  expect(screen.getByText(/You said how you feel on Oct 12, 2026\./)).toBeTruthy();
  expect(screen.getAllByText('Oct 11, 2026').length).toBeGreaterThan(0);
  expect(screen.queryByText(/2026-10-1/)).toBeNull();
});

test('a failed save line carries the alert role like its siblings', async () => {
  global.fetch = jest.fn(async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  await renderPanel();
  await submit();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('That was not saved. Try again, or tell a coach how you feel.');
});

describe('REREAD-3 a re-read that fails after a weight was shown (21D-F3)', () => {
  const stored = { body_mass: { latest: { observation_id: 'o1', kilograms: 0, pounds: 152.4, observed_at: '2026-10-04T17:00:00.000Z' }, correctable_entries: [] } };

  async function mountThenFailOnReturn(failure: 'throw' | 'status') {
    let reads = 0;
    global.fetch = jest.fn(async (input: unknown) => {
      if (String(input).endsWith('/api/pilot/athlete/check-in/body-mass')) {
        reads += 1;
        if (reads === 1) return jsonResponse(stored);
        if (failure === 'throw') throw new Error('offline');
        return jsonResponse({ error: 'down' }, false);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    expect((await screen.findByTestId('own-body-mass')).textContent).toContain('Your latest body mass: 152.4 lb');
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  test.each(['throw', 'status'] as const)('REREAD-3 says it could not be checked, not the old weight (%s)', async (failure) => {
    await mountThenFailOnReturn(failure);
    const block = screen.getByTestId('own-body-mass');
    expect(block.textContent).toContain('Your latest body mass could not be checked just now.');
    expect(block.textContent).not.toContain('152.4');
  });
});

describe('a check-in whose weight failed gets its weight added once (CHECKIN-1, 22D-F2)', () => {
  const checkInUrl = '/api/pilot/athlete/check-in';
  async function failedThenOpen(addAnswer: Record<string, unknown> | 'network', after: { read?: unknown } = {}) {
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url.endsWith(checkInUrl) && body && 'check_in_id' in body) {
        if (addAnswer === 'network') throw new Error('offline');
        return jsonResponse(addAnswer);
      }
      if (url.endsWith(checkInUrl)) {
        return jsonResponse({ item: { check_in_id: 'ci-1' }, already_checked_in: false, body_mass_saved: false, body_mass_failed: true });
      }
      return jsonResponse(after.read ?? { body_mass: null });
    }) as unknown as typeof fetch;
    const { rerender } = render(
      <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />,
    );
    openMoreDetail();
    fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '152.4' } });
    await submit();
    await act(async () => {
      rerender(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    return calls;
  }
  const addClick = async () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add body mass' })); });

  test('says the check-in saved and the weight did not, and offers the control pre-filled', async () => {
    await failedThenOpen({});
    expect(screen.getByRole('status').textContent).toBe('Your check-in is saved. Your body mass did not save. You can add it below.');
    expect((screen.getByLabelText('Body mass') as HTMLInputElement).value).toBe('152.4');
  });

  test('posts the saved check-in id and the weight; saved closes the control and says so', async () => {
    const calls = await failedThenOpen({ item: { check_in_id: 'ci-1' }, already_checked_in: true, body_mass_saved: true, body_mass_failed: false });
    await addClick();
    const add = calls.find((call) => call.body && 'check_in_id' in call.body);
    expect(add?.body).toEqual({ check_in_id: 'ci-1', body_mass: 152.4, body_mass_unit: 'lb' });
    expect(screen.getByRole('status').textContent).toBe('Body mass saved: 152.4 lb.');
    expect(screen.queryByRole('button', { name: 'Add body mass' })).toBeNull();
  });

  test('a second failure keeps the control; a stored weight removes it', async () => {
    await failedThenOpen({ body_mass_saved: false, body_mass_failed: true });
    await addClick();
    expect(screen.getByRole('button', { name: 'Add body mass' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Your body mass did not save');
  });

  test('already stored: said, control gone', async () => {
    await failedThenOpen({ body_mass_saved: false, body_mass_failed: false });
    await addClick();
    expect(screen.getByRole('status').textContent).toContain('one is already stored for today');
    expect(screen.queryByRole('button', { name: 'Add body mass' })).toBeNull();
  });

  test('a network failure keeps the control', async () => {
    await failedThenOpen('network');
    await addClick();
    expect(screen.getByRole('button', { name: 'Add body mass' })).toBeTruthy();
  });

  test('no control when the weight saved, or none was entered', async () => {
    installFetch(true, false);
    render(<AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    openMoreDetail();
    fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '152.4' } });
    await submit();
    expect(screen.queryByRole('button', { name: 'Add body mass' })).toBeNull();
  });

  test('editing the add-weight field after the check-in saved does not put the draft back', async () => {
    installFetch(false, true);
    const onDraftChange = jest.fn();
    const props = { recent: [], loading: false, loadError: null, onSaved: () => undefined, onDraftChange };
    const { rerender } = render(<AthleteCheckInPanel today={null} {...props} />);
    openMoreDetail();
    fireEvent.change(screen.getByLabelText('Body mass (optional)'), { target: { value: '152.4' } });
    await submit();
    await act(async () => { rerender(<AthleteCheckInPanel today={savedRecord() as never} {...props} />); });
    onDraftChange.mockClear();
    fireEvent.change(screen.getByLabelText('Body mass'), { target: { value: '153' } });
    fireEvent.change(screen.getByLabelText('Body mass unit'), { target: { value: 'kg' } });
    expect(onDraftChange).not.toHaveBeenCalled();
  });
});

// WEIGH-1 (19A-F3): the check-in saved and today's baseline did not. The view
// says so, with Try again, which retries only the baseline.
describe('today\'s baseline that did not save is said, with Try again (WEIGH-1, 19A-F3)', () => {
  const checkInUrl = '/api/pilot/athlete/check-in';
  const LINE = 'Your check-in is saved. Today\'s baseline did not save.';
  type RetryAnswer = { ok: boolean; body: Record<string, unknown> } | 'network' | 'hold';

  async function checkInThenView(baselineFailed: boolean, answers: RetryAnswer[] = []) {
    const calls: Array<Record<string, unknown> | null> = [];
    let release: ((value: Response) => void) | null = null;
    global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      if (url.endsWith(checkInUrl) && body && 'retry_baseline' in body) {
        calls.push(body);
        const answer = answers.shift() ?? { ok: true, body: { baseline_failed: false } };
        if (answer === 'network') throw new Error('offline');
        if (answer === 'hold') return new Promise<Response>((resolve) => { release = resolve; });
        return jsonResponse(answer.body, answer.ok);
      }
      if (url.endsWith(checkInUrl)) {
        return jsonResponse({
          item: { check_in_id: 'ci-1' }, already_checked_in: false,
          body_mass_saved: false, body_mass_failed: false, baseline_failed: baselineFailed,
        });
      }
      return jsonResponse({ body_mass: null });
    }) as unknown as typeof fetch;
    const { rerender } = render(
      <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />,
    );
    await submit();
    await act(async () => {
      rerender(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    return { calls, release: (value: Response) => release?.(value) };
  }
  const tryAgain = async () => act(async () => {
    fireEvent.click(within(screen.getByTestId('baseline-failed')).getByRole('button', { name: 'Try again' }));
  });

  test('a failed baseline is said, with Try again; a saved one says nothing', async () => {
    await checkInThenView(true);
    expect(within(screen.getByTestId('baseline-failed')).getByRole('status').textContent).toBe(LINE);
    expect(within(screen.getByTestId('baseline-failed')).getByRole('button', { name: 'Try again' })).toBeTruthy();
    cleanup();
    await checkInThenView(false);
    expect(screen.queryByTestId('baseline-failed')).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  test('Try again sends today\'s check-in id and retry_baseline only; saved removes the line', async () => {
    const { calls } = await checkInThenView(true, [{ ok: true, body: { already_checked_in: true, baseline_failed: false } }]);
    await tryAgain();
    expect(calls).toEqual([{ check_in_id: 'ci-1', retry_baseline: true }]);
    expect(screen.queryByTestId('baseline-failed')).toBeNull();
  });

  test('a repeat failure or a network failure keeps the line and Try again', async () => {
    const { calls } = await checkInThenView(true, [{ ok: true, body: { baseline_failed: true } }, 'network']);
    await tryAgain();
    expect(screen.getByTestId('baseline-failed').textContent).toContain(LINE);
    await tryAgain();
    expect(screen.getByTestId('baseline-failed').textContent).toContain(LINE);
    expect(within(screen.getByTestId('baseline-failed')).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(calls).toHaveLength(2);
  });

  test('a refusal shows its reason and offers no button that would only be refused again', async () => {
    await checkInThenView(true, [{ ok: false, body: { error: 'That check-in is not today\'s. Check in again to save today\'s baseline.' } }]);
    await tryAgain();
    expect(screen.getByTestId('baseline-failed').textContent).toBe('That check-in is not today\'s. Check in again to save today\'s baseline.');
    expect(within(screen.getByTestId('baseline-failed')).queryByRole('button')).toBeNull();
  });

  test.each([500, 401, 503])('a %s on the retry is the same line, and Try again stays', async (status) => {
    const { calls } = await checkInThenView(true);
    const failing = jest.fn(async (...args: unknown[]) => {
      void args;
      return { ok: false, status, json: async () => ({ error: 'Internal server error' }) };
    });
    global.fetch = failing as unknown as typeof fetch;
    await tryAgain();
    expect(calls).toHaveLength(0);
    expect(JSON.parse(String((failing.mock.calls[0][1] as RequestInit).body))).toEqual({ check_in_id: 'ci-1', retry_baseline: true });
    const block = screen.getByTestId('baseline-failed');
    expect(within(block).getByRole('status').textContent).toBe(LINE);
    expect(block.textContent).not.toContain('Internal server error');
    expect(within(block).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test('a new day\'s check-in made elsewhere while this view stays open does not inherit the line', async () => {
    global.fetch = jest.fn(async (input: unknown) => (String(input).endsWith(checkInUrl)
      ? jsonResponse({ item: { check_in_id: 'ci-1' }, already_checked_in: false, baseline_failed: true })
      : jsonResponse({ body_mass: null }))) as unknown as typeof fetch;
    const props = { recent: [], loading: false, loadError: null, onSaved: () => undefined };
    const { rerender } = render(<AthleteCheckInPanel today={null} {...props} />);
    await submit();
    await act(async () => { rerender(<AthleteCheckInPanel today={savedRecord() as never} {...props} />); });
    expect(screen.getByTestId('baseline-failed')).toBeTruthy();
    await act(async () => {
      rerender(<AthleteCheckInPanel today={{ ...savedRecord(), check_in_id: 'ci-2', checked_in_on: '2026-10-05' } as never} {...props} />);
    });
    expect(screen.queryByTestId('baseline-failed')).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  test('Try again keeps the gym-floor tap size and names the line it acts on', async () => {
    await checkInThenView(true);
    const block = screen.getByTestId('baseline-failed');
    const button = within(block).getByRole('button', { name: 'Try again' });
    expect(button.className).toContain('btn--kiosk');
    expect(button.getAttribute('aria-describedby')).toBe(within(block).getByRole('status').id);
  });

  test('two presses in the same tick send one retry', async () => {
    const { calls, release } = await checkInThenView(true, ['hold']);
    const button = within(screen.getByTestId('baseline-failed')).getByRole('button', { name: 'Try again' });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await act(async () => { release(jsonResponse({ baseline_failed: false })); });
    expect(calls).toHaveLength(1);
    expect(screen.queryByTestId('baseline-failed')).toBeNull();
  });
});

// WEIGH-1 (18I-F5, 20B-F7): a failed first weight read says so, with Try
// again; the weight and the correction controls appear once a read succeeds.
describe('a failed first weight read says so, with Try again (WEIGH-1, 18I-F5, 20B-F7)', () => {
  const stored = {
    body_mass: {
      latest: { observation_id: 'o1', kilograms: 0, pounds: 152.4, observed_at: '2026-10-04T17:00:00.000Z' },
      correctable_entries: [{ observation_id: 'o1', kilograms: 0, pounds: 152.4, observed_at: '2026-10-04T17:00:00.000Z' }],
    },
  };
  async function mountWithReads(reads: Array<'ok' | 'status' | 'throw'>) {
    const seen: string[] = [];
    global.fetch = jest.fn(async (input: unknown) => {
      if (String(input).endsWith('/api/pilot/athlete/check-in/body-mass')) {
        const next = reads.shift() ?? 'ok';
        seen.push(next);
        if (next === 'throw') throw new Error('offline');
        if (next === 'status') return jsonResponse({ error: 'down' }, false);
        return jsonResponse(stored);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    return seen;
  }
  const tryAgain = async () => act(async () => {
    fireEvent.click(within(screen.getByTestId('own-body-mass')).getByRole('button', { name: 'Try again' }));
  });

  test.each(['status', 'throw'] as const)('a failed first read (%s) says "Couldn\'t load your weight." with Try again, and no correction controls', async (failure) => {
    await mountWithReads([failure]);
    const block = await screen.findByTestId('own-body-mass');
    expect(within(block).getByRole('status').textContent).toBe('Couldn\'t load your weight.');
    expect(within(block).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByTestId('body-mass-entries')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
  });

  test('Try again reads again; once a read succeeds the weight and the correction controls show', async () => {
    const seen = await mountWithReads(['status', 'ok']);
    await screen.findByTestId('own-body-mass');
    await tryAgain();
    expect(seen).toEqual(['status', 'ok']);
    const block = screen.getByTestId('own-body-mass');
    expect(block.textContent).toContain('Your latest body mass: 152.4 lb');
    expect(block.textContent).not.toContain('Couldn\'t load your weight.');
    expect(screen.getByTestId('body-mass-entries')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Correct the 152.4 lb entry/ })).toBeTruthy();
  });

  test('Try again says it is loading until that read answers, and keeps the tap size', async () => {
    let finish: ((value: Response) => void) | null = null;
    let reads = 0;
    global.fetch = jest.fn(async () => {
      reads += 1;
      if (reads === 1) return jsonResponse({ error: 'down' }, false);
      return new Promise<Response>((resolve) => { finish = resolve; });
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    const block = await screen.findByTestId('own-body-mass');
    const button = within(block).getByRole('button', { name: 'Try again' });
    expect(button.className).toContain('btn--kiosk');
    expect(button.getAttribute('aria-describedby')).toBe(within(block).getByRole('status').id);
    await tryAgain();
    expect(within(screen.getByTestId('own-body-mass')).getByRole('button', { name: 'Loading…' })).toBeDisabled();
    await act(async () => { finish?.(jsonResponse({ error: 'down' }, false)); });
    expect(within(screen.getByTestId('own-body-mass')).getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  test('after a read that found no weight, a later failed read still shows nothing', async () => {
    let reads = 0;
    global.fetch = jest.fn(async () => {
      reads += 1;
      return reads === 1 ? jsonResponse({ body_mass: null }) : jsonResponse({ error: 'down' }, false);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reads).toBe(2);
    expect(screen.queryByTestId('own-body-mass')).toBeNull();
    expect(screen.queryByText('Couldn\'t load your weight.')).toBeNull();
  });

  test('a read that finds no weight after a failed one shows nothing', async () => {
    const reads: Array<'status' | 'none'> = ['status', 'none'];
    global.fetch = jest.fn(async () => (reads.shift() === 'status'
      ? jsonResponse({ error: 'down' }, false)
      : jsonResponse({ body_mass: null }))) as unknown as typeof fetch;
    await act(async () => {
      render(<AthleteCheckInPanel today={savedRecord() as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    });
    await screen.findByTestId('own-body-mass');
    await tryAgain();
    expect(screen.queryByTestId('own-body-mass')).toBeNull();
  });

  test('a Try again that fails again keeps the same line and button', async () => {
    const seen = await mountWithReads(['throw', 'status']);
    await screen.findByTestId('own-body-mass');
    await tryAgain();
    expect(seen).toEqual(['throw', 'status']);
    const block = screen.getByTestId('own-body-mass');
    expect(within(block).getByRole('status').textContent).toBe('Couldn\'t load your weight.');
    expect(within(block).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(block.textContent).not.toContain('could not be checked just now');
  });
});
