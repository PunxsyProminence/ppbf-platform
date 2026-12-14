/**
 * @jest-environment jsdom
 */

/*
 * The coach's speed and change-of-direction panel (lane ATHL-1, CAP-D-005). Pinned: it reads ONE
 * athlete, shows times as recorded with the plain difference from the time before (never
 * better/worse, no score or ranking), does not compare times taken two ways, sends only the
 * turning feet filled in, and says so when the read fails instead of showing an empty record.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import AthleticismTestsPanel from './AthleticismTestsPanel';

const timed = (id: string, protocol_id: string, administered_on: string, value: number, method: string, side = 'none', note = '') => ({
  assessment_id: id, protocol_id, kind: 'timed', administered_on, recorded_at: `${administered_on}T18:00:00.000Z`, value,
  shuttle: null, skill_family_id: null, assessor_role: 'coach', note, timing: { method, side, best_of: 3 },
});

const PAYLOAD = {
  ok: true,
  timed_protocols: [
    { protocol_id: 'ppbf-sprint-10m', name: '10-m sprint', summary: 'Standing start.', equipment: 'Two lines 10 m apart', sided: false, best_of: 3, max_seconds: 30 },
    { protocol_id: 'ppbf-cod-505-5m', name: '505 out-and-back (5 m)', summary: 'Turn at 5 m.', equipment: 'Two lines 5 m apart', sided: true, best_of: 3, max_seconds: 30 },
    { protocol_id: 'ppbf-shuttle-4x10m', name: '4 x 10 m shuttle run', summary: 'Sponges.', equipment: 'Three sponges', sided: false, best_of: 1, max_seconds: 60 },
  ],
  timing_methods: [{ id: 'phone_app', label: 'Phone timing app' }, { id: 'stopwatch', label: 'Stopwatch' }],
  history: [
    timed('t3', 'ppbf-sprint-10m', '2026-12-01', 2.08, 'phone_app', 'none', 'indoor'),
    timed('t2', 'ppbf-sprint-10m', '2026-11-01', 2.14, 'phone_app'),
    timed('t1', 'ppbf-sprint-10m', '2026-10-01', 2.3, 'stopwatch'),
    timed('t4', 'ppbf-cod-505-5m', '2026-11-01', 2.61, 'phone_app', 'left'),
    { assessment_id: 'j1', protocol_id: 'ppbf-jump-cmj-height', kind: 'jump', administered_on: '2026-11-01', recorded_at: '2026-11-01T18:00:00.000Z',
      value: 41, shuttle: null, skill_family_id: null, assessor_role: 'coach', note: '' },
  ],
  history_truncated: false,
};

let fetchMock: jest.Mock;
const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

beforeEach(() => {
  fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(201, { ok: true });
    return respond(200, PAYLOAD);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

const posts = () => fetchMock.mock.calls
  .filter(([, init]) => init?.method === 'POST')
  .map(([, init]) => JSON.parse(String(init?.body)));

test('reads one athlete and lists times by test and turning foot, each beside the time before it', async () => {
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath 1" athleteName="Sam" />); });
  expect(String(fetchMock.mock.calls[0][0])).toContain('/api/pilot/coach/assessments?athlete_id=ath%201');
  expect(screen.getByText('Speed and change-of-direction times for Sam')).toBeTruthy();
  expect(screen.getByRole('heading', { name: '10-m sprint' })).toBeTruthy();
  expect(screen.getByText('505 out-and-back (5 m), turning off the left foot')).toBeTruthy();
  expect(screen.getByText('2.08 s')).toBeTruthy();
  expect(screen.getByText(/Phone timing app, coach\) — indoor/)).toBeTruthy();
  expect(screen.getByText('0.06 s less than on November 1, 2026.')).toBeTruthy();
  // The October time was taken with a stopwatch: not compared.
  expect(screen.getByText('Not compared with October 1, 2026: that time was taken another way (Stopwatch).')).toBeTruthy();
  // The jump is not this panel's.
  expect(screen.queryByText(/41/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/faster|slower|improv|better|worse|best time|average|rank|score|personal best/i);
});

test('two times with no method are shown, never compared, and say the way is not recorded', async () => {
  const older = timed('o1', 'ppbf-sprint-10m', '2026-10-01', 2.5, '');
  const newer = timed('o2', 'ppbf-sprint-10m', '2026-11-01', 2.1, '');
  fetchMock.mockImplementation(async () => respond(200, { ...PAYLOAD, history: [newer, older] }));
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="Sam" />); });
  expect(screen.getByText('Not compared with October 1, 2026: the way a time was taken is not recorded.')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/less than|more than|\(\)|undefined/);
});

test('a failed read says unavailable, never an empty record', async () => {
  fetchMock.mockImplementation(async () => respond(500, {}));
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
  expect(screen.getByRole('alert').textContent).toContain('times unavailable');
  expect(screen.queryByText('No times recorded yet.')).toBeNull();
  expect(screen.queryByText('Save time')).toBeNull();
});

test('a 505 save sends only the turning feet filled in, with the method and date, and reloads', async () => {
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-cod-505-5m' } });
  fireEvent.change(screen.getByLabelText('How it was timed'), { target: { value: 'stopwatch' } });
  fireEvent.change(screen.getByLabelText('Test date (blank = today)'), { target: { value: '2026-12-02' } });
  fireEvent.change(screen.getByLabelText('Turning off the right foot, best of 3 (seconds)'), { target: { value: '2.47' } });
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(posts()).toEqual([{
    kind: 'timed_test', athlete_id: 'ath-1', protocol_id: 'ppbf-cod-505-5m', method: 'stopwatch',
    times: [{ side: 'right', seconds: 2.47 }], administered_on: '2026-12-02', note: '', request_key: expect.any(String),
  }]);
  expect(screen.getByRole('status').textContent).toBe('Time saved.');
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST')).toHaveLength(2);
});

test('the 4 x 10 m shuttle asks for one try and one time', async () => {
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-shuttle-4x10m' } });
  expect(screen.getByLabelText('Time, one try (seconds)')).toBeTruthy();
  expect(screen.queryByLabelText(/left foot/)).toBeNull();
});

test('nothing is sent without a test, a method and a time; a refusal shows the server\'s words', async () => {
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toBe('Choose a test and how it was timed.');

  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-sprint-10m' } });
  fireEvent.change(screen.getByLabelText('How it was timed'), { target: { value: 'phone_app' } });
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toBe('Enter at least one time in seconds.');

  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST'
    ? respond(400, { error: 'Enter the time in seconds, more than 0 and under 30.' })
    : respond(200, PAYLOAD)));
  fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value: '45' } });
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(screen.getByRole('alert').textContent).toBe('Enter the time in seconds, more than 0 and under 30.');
});

// REREAD-1 (20D-F3): a saved time tells the page (so its retest panel reads again); absent, nothing changes.
test('a saved time calls onSaved once; a refused save and a panel with no onSaved do neither', async () => {
  const onSaved = jest.fn();
  await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" onSaved={onSaved} />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-sprint-10m' } });
  fireEvent.change(screen.getByLabelText('How it was timed'), { target: { value: 'phone_app' } });
  fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value: '45' } });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST'
    ? respond(400, { error: 'Enter the time in seconds, more than 0 and under 30.' })
    : respond(200, PAYLOAD)));
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value: '2.1' } });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST'
    ? respond(201, { ok: true })
    : respond(200, PAYLOAD)));
  await act(async () => { fireEvent.click(screen.getByText('Save time')); });
  expect(onSaved).toHaveBeenCalledTimes(1);
});

// ---- REREAD-4: the screen comes back into view ----
let rereadTick = 0;
function setVisible() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
}
/** The person comes back to the tab: past the hook's one-second gap, visible, event fired. */
async function comeBack() {
  setVisible();
  rereadTick += 1;
  const at = Date.now() + 5000 * rereadTick;
  jest.spyOn(Date, 'now').mockReturnValue(at);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
afterAll(() => jest.restoreAllMocks());

describe('REREAD-4: the timed-test panel on return', () => {
  test('a time another coach saved shows on return', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    expect(screen.queryByText('1.99 s')).toBeNull();
    fetchMock.mockImplementation(async () => respond(200, { ...PAYLOAD, history: [timed('t9', 'ppbf-sprint-10m', '2026-12-09', 1.99, 'phone_app'), ...PAYLOAD.history] }));
    await comeBack();
    expect(screen.getByText('1.99 s')).toBeTruthy();
  });

  test('a failed re-read keeps the times on screen', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    fetchMock.mockImplementation(async () => respond(500, {}));
    await comeBack();
    expect(screen.getByText('2.08 s')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// ---- TESTPANELS-2 (36-F7, 36-F8, 36-F9, 36-F12 and the lost-reply check) ----
describe('TESTPANELS-2', () => {
  async function fillSprint(value: string, date = '') {
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-sprint-10m' } });
    fireEvent.change(screen.getByLabelText('How it was timed'), { target: { value: 'phone_app' } });
    fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value } });
    if (date) fireEvent.change(screen.getByLabelText('Test date (blank = today)'), { target: { value: date } });
  }
  const lost = (freshHistory: unknown[] | null) => fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(500, {});
    return freshHistory === null ? respond(500, {}) : respond(200, { ...PAYLOAD, history: freshHistory });
  });

  test('36-F9: a blank date is sent blank', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillSprint('2.1');
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    expect('administered_on' in posts()[0]).toBe(false);
  });

  test('36-F8: after a lost reply, both messages say a changed form is saved as a new result', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillSprint('2.1');
    lost(PAYLOAD.history);
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    expect(screen.getByRole('alert').textContent).toContain('If you change anything, it is saved as a new result.');
    lost(null);
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    expect(screen.getByRole('alert').textContent).toContain('could not be read');
    expect(screen.getByRole('alert').textContent).toContain('If you change anything, it is saved as a new result.');
  });

  test('lost reply: an older result with the same test, side, value and day never answers for this one', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    // t3 on screen: 10-m sprint, 2.08 s, 2026-12-01.
    await fillSprint('2.08', '2026-12-01');
    lost(PAYLOAD.history);
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    expect(screen.getByRole('alert').textContent).toContain('does not show this time yet');
    expect(screen.getByRole('alert').textContent).not.toContain('shows a time like this one');
  });

  test('lost reply: a row that was not on screen when Save was pressed shows it was recorded, also for a blank date', async () => {
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillSprint('2.08');
    lost([timed('new1', 'ppbf-sprint-10m', '2026-12-14', 2.08, 'phone_app'), ...PAYLOAD.history]);
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    expect(screen.getByRole('alert').textContent).toContain('shows a time like this one');
  });

  test('36-F12: a number typed for the next test during a save is kept, even when it equals the one sent', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') { await held; return respond(201, { ok: true }); }
      return respond(200, PAYLOAD);
    });
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillSprint('2.1');
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-shuttle-4x10m' } });
    fireEvent.change(screen.getByLabelText('Time, one try (seconds)'), { target: { value: '2.1' } });
    await act(async () => { release(); });
    expect((screen.getByLabelText('Time, one try (seconds)') as HTMLInputElement).value).toBe('2.1');
  });

  test('36-F7: a save that finishes after the panel is gone reads nothing and tells nobody', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') { await held; return respond(201, { ok: true }); }
      return respond(200, PAYLOAD);
    });
    const onSaved = jest.fn();
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" onSaved={onSaved} />); });
    await fillSprint('2.1');
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    const readsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
    view.unmount();
    await act(async () => { release(); });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST')).toHaveLength(readsBefore);
    expect(onSaved).not.toHaveBeenCalled();
  });
});
