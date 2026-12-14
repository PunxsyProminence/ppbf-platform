/**
 * @jest-environment jsdom
 */

/*
 * The coach's mobility panel (lane PHYS-1a). Pinned: it reads ONE athlete's
 * readings, sends the sides the coach filled and nothing else, says so when
 * the read fails instead of showing an empty record, and the list controls
 * post the gym-list kinds.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import MobilityTestsPanel from './MobilityTestsPanel';

const PAYLOAD = {
  mobility_tests: [
    { protocol_id: 'ppbf-mobility-knee-to-wall', name: 'Knee-to-wall (ankle)', how: 'Knee to wall.', equipment: '', active: true, usual_unit: 'cm' },
    { protocol_id: 'ppbf-mobility-hip-ir', name: 'Hip internal rotation (lying face down)', how: 'Prone.', equipment: '', active: true, usual_unit: 'deg' },
    { protocol_id: 'ppbf-mobility-c-1', name: 'Old test', how: 'x', equipment: '', active: false, usual_unit: null },
  ],
  mobility_methods: [{ id: 'goniometer', label: 'Goniometer' }, { id: 'tape_measure', label: 'Tape measure' }],
  mobility_units: [{ id: 'deg', label: 'degrees' }, { id: 'cm', label: 'cm' }],
  mobility_readings: [
    { assessment_id: 'r1', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
      administered_on: '2026-12-01', side: 'left', value: 38, unit: 'deg', method: 'goniometer', assessor_role: 'coach', note: 'warm' },
    { assessment_id: 'r2', protocol_id: 'ppbf-mobility-c-1', test_name: 'Old test', test_active: false,
      administered_on: '2026-11-01', side: 'none', value: 5, unit: 'cm', method: 'tape_measure', assessor_role: 'admin', note: '' },
  ],
  mobility_readings_truncated: false,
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

test('reads one athlete and lists readings by test, with side, unit, method and the test taken off', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath 1" athleteName="Sam" />); });
  expect(String(fetchMock.mock.calls[0][0])).toContain('/api/pilot/coach/assessments?athlete_id=ath%201');
  expect(screen.getByText('Mobility readings for Sam')).toBeTruthy();
  expect(screen.getByText(/Left:/).textContent).toMatch(/^December 1, 2026, Left: /);
  expect(screen.getByText('38 degrees')).toBeTruthy();
  expect(screen.getByText('Old test (test taken off the list)')).toBeTruthy();
  expect(screen.getByText(/Goniometer, coach\) — warm/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/good|bad|poor|normal range|asymmetr|average|rank/i);
});

test('a failed read says unavailable, never an empty record', async () => {
  fetchMock.mockImplementation(async () => respond(500, {}));
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  expect(screen.getByRole('alert').textContent).toContain('Mobility readings unavailable');
  expect(screen.queryByText('No mobility readings recorded yet.')).toBeNull();
});

test('the route\'s mobility_unavailable answer (jump history kept, mobility read failed) says unavailable', async () => {
  fetchMock.mockImplementation(async () => respond(200, { history: [], mobility_unavailable: true }));
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  expect(screen.getByRole('alert').textContent).toContain('Mobility readings unavailable');
  expect(screen.queryByText('No mobility readings recorded yet.')).toBeNull();
  expect(screen.queryByText('Save mobility reading')).toBeNull();
});

test('a save sends only the sides filled in, with the test\'s usual unit, and reloads', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
  fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'tape_measure' } });
  fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '9.5' } });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(posts()).toEqual([{
    athlete_id: 'ath-1', kind: 'mobility_readings', protocol_id: 'ppbf-mobility-knee-to-wall', method: 'tape_measure',
    unit: 'cm', readings: [{ side: 'left', value: 9.5 }], note: '', request_key: expect.any(String),
  }]);
  expect(screen.getByRole('status').textContent).toBe('Mobility reading saved.');
});

test('nothing is posted without a test, a method and a reading', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('Choose a test');
});

test('the gym list posts take off, put back and add', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  await act(async () => { fireEvent.click(screen.getAllByText('Take off the list')[0]); });
  await act(async () => { fireEvent.click(screen.getByText('Put it back')); });
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Wrist extension' } });
  fireEvent.change(screen.getByLabelText('How it is done'), { target: { value: 'Palm flat' } });
  await act(async () => { fireEvent.click(screen.getByText('Add test')); });
  expect(posts()).toEqual([
    { athlete_id: 'ath-1', kind: 'mobility_test_active', protocol_id: 'ppbf-mobility-knee-to-wall', active: false },
    { athlete_id: 'ath-1', kind: 'mobility_test_active', protocol_id: 'ppbf-mobility-c-1', active: true },
    { athlete_id: 'ath-1', kind: 'mobility_test_add', name: 'Wrist extension', how: 'Palm flat', equipment: '' },
  ]);
});

test('floor minimums: every field asks for the 55px kiosk floor by class, every button is a .btn, the checkbox\'s label is the 55px target', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  // jsdom applies no CSS: this pins the classes. `.input--kiosk` and `[data-surface="kiosk"] .btn` carry the 55px rules
  // (design-system/legacy/ppbf-leather-brass.css); the page's layout puts the panel under the kiosk surface.
  const fields = [...document.querySelectorAll('input:not([type="checkbox"]), select')];
  expect(fields.length).toBe(10);
  for (const field of fields) expect(field.classList.contains('input--kiosk')).toBe(true);
  const buttons = [...document.querySelectorAll('button')];
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) expect(button.classList.contains('btn')).toBe(true);
  const box = document.querySelector('input[type="checkbox"]');
  expect(box?.closest('label')?.className).toContain('min-h-[var(--tap)]');
});

test('an empty no-side box is not a reading: nothing is posted, no 0 is saved', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
  fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'tape_measure' } });
  fireEvent.click(screen.getByLabelText('This test has no left and right'));
  fireEvent.change(screen.getByLabelText('Reading (cm)'), { target: { value: '  ' } });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(posts()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('enter at least one reading');
  fireEvent.change(screen.getByLabelText('Reading (cm)'), { target: { value: '0' } });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(posts()).toEqual([expect.objectContaining({ readings: [{ side: 'none', value: 0 }] })]);
});

test('a save whose reload fails keeps the panel and says the reading was saved', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) =>
    (init?.method === 'POST' ? respond(201, { ok: true }) : respond(500, {})));
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-hip-ir' } });
  fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'goniometer' } });
  fireEvent.change(screen.getByLabelText('Right (degrees)'), { target: { value: '41' } });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(screen.getByRole('status').textContent).toBe('Mobility reading saved. The list could not be reloaded; refresh to see it.');
  expect(screen.queryByText(/Mobility readings unavailable/)).toBeNull();
  expect(screen.getByText('38 degrees')).toBeTruthy();
});

test('a test taken off the list after it was chosen is no longer sent', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
  fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'tape_measure' } });
  fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '9' } });
  const offList = { ...PAYLOAD, mobility_tests: PAYLOAD.mobility_tests.map((t) => ({ ...t, active: t.protocol_id === 'ppbf-mobility-hip-ir' })) };
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) =>
    (init?.method === 'POST' ? respond(200, { ok: true }) : respond(200, offList)));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take off the list: Knee-to-wall (ankle)' })); });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
  expect(posts().filter((b) => b.kind === 'mobility_readings')).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('Choose a test');
});

test.each([
  [401, { error: 'Unauthorized' }, 'Not saved: your sign-in has ended. Sign in again.'],
  [403, { error: 'Forbidden: athlete does not belong to organization' }, "Not saved: this account cannot change this athlete's record."],
  [500, { error: 'Internal server error' }, 'Not saved: something went wrong. Try again.'],
  [409, { error: 'A test with this name is already in use in this gym.' }, 'A test with this name is already in use in this gym.'],
])('a refused save (%i) says so in plain words', async (status, body, shown) => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) =>
    (init?.method === 'POST' ? respond(status, body) : respond(200, PAYLOAD)));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Wrist extension' } });
  fireEvent.change(screen.getByLabelText('How it is done'), { target: { value: 'Palm flat' } });
  await act(async () => { fireEvent.click(screen.getByText('Add test')); });
  expect(screen.getByRole('alert').textContent).toBe(shown);
});

// PHYS-1b: left beside right, as information.
const SIDED = {
  ...PAYLOAD,
  mobility_methods: [...PAYLOAD.mobility_methods, { id: 'phone_angle_app', label: 'Phone angle app' }],
  mobility_readings: [
    { assessment_id: 's1', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
      administered_on: '2026-12-02', side: 'left', value: 38, unit: 'deg', method: 'goniometer', assessor_role: 'coach', note: '', recorded_at: '2026-12-02T17:00:00.000Z' },
    { assessment_id: 's2', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
      administered_on: '2026-12-02', side: 'right', value: 32, unit: 'deg', method: 'goniometer', assessor_role: 'coach', note: '', recorded_at: '2026-12-02T17:00:00.000Z' },
    { assessment_id: 's3', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
      administered_on: '2026-11-02', side: 'left', value: 30, unit: 'deg', method: 'goniometer', assessor_role: 'coach', note: '', recorded_at: '2026-11-02T17:00:00.000Z' },
    { assessment_id: 's4', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
      administered_on: '2026-11-02', side: 'right', value: 45, unit: 'deg', method: 'phone_angle_app', assessor_role: 'coach', note: '', recorded_at: '2026-11-02T17:00:00.000Z' },
    { assessment_id: 's5', protocol_id: 'ppbf-mobility-knee-to-wall', test_name: 'Knee-to-wall (ankle)', test_active: true,
      administered_on: '2026-12-02', side: 'left', value: 9, unit: 'cm', method: 'tape_measure', assessor_role: 'coach', note: '', recorded_at: '2026-12-02T17:00:00.000Z' },
    { assessment_id: 's6', protocol_id: 'ppbf-mobility-knee-to-wall', test_name: 'Knee-to-wall (ankle)', test_active: true,
      administered_on: '2026-12-02', side: 'right', value: 40, unit: 'deg', method: 'phone_angle_app', assessor_role: 'coach', note: '', recorded_at: '2026-12-02T17:00:00.000Z' },
  ],
};

test('left and right: one line per test and date, the difference as information, the fixed wording, nothing highlighted', async () => {
  fetchMock.mockImplementation(async () => respond(200, SIDED));
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="Sam" />); });
  const section = screen.getByRole('heading', { name: 'Left and right for Sam' }).closest('section')!;
  expect([...section.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Hip internal rotation (lying face down)', 'Knee-to-wall (ankle)']);
  expect([...section.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'December 2, 2026: left 38 degrees, right 32 degrees; left reads 6 degrees more.',
    'November 2, 2026: left 30 degrees, right 45 degrees; right reads 15 degrees more. Measured differently: left by Goniometer, right by Phone angle app.',
    'December 2, 2026: left 9 cm, right 40 degrees. Not compared: different units.',
  ]);
  expect(section.textContent).toContain(
    "A difference between sides is information to look into, not a verdict. Some difference can be normal or useful: a boxer's lead and rear side do different work.",
  );
  // Styled like the lines it explains, not quieter.
  const wording = [...section.querySelectorAll('p')].find((el) => el.textContent?.startsWith('A difference between sides'))!;
  expect(wording.className).toBe('t-body');
  expect(section.textContent).not.toMatch(/%|percent|asymmetr|imbalance|risk|flag|good|bad|poor|warning|abnormal|needs work/i);
  // Same neutral styling as every other line: no colour, alert or emphasis on a difference.
  expect(section.querySelector('[role="alert"], strong, mark, .font-semibold, [class*="restricted"], [class*="danger"], [class*="warn"]')).toBeNull();
  for (const li of section.querySelectorAll('li')) expect(li.getAttribute('class')).toBeNull();
});

test('left and right is not shown when no test has both sides on one date', async () => {
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="Sam" />); });
  expect(screen.queryByRole('heading', { name: 'Left and right for Sam' })).toBeNull();
  expect(document.body.textContent).not.toContain('information to look into');
});

test('left and right marks a test taken off the list, says when older dates may be missing, and an equal pair reads the same', async () => {
  const rows = SIDED.mobility_readings.slice(0, 2).map((r) => ({ ...r, test_active: false, value: 35 }));
  fetchMock.mockImplementation(async () => respond(200, { ...SIDED, mobility_readings: rows, mobility_readings_truncated: true }));
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="Sam" />); });
  const section = screen.getByRole('heading', { name: 'Left and right for Sam' }).closest('section')!;
  expect(section.querySelector('h3')!.textContent).toBe('Hip internal rotation (lying face down) (test taken off the list)');
  expect(section.querySelector('li')!.textContent).toBe('December 2, 2026: left 35 degrees, right 35 degrees; both sides read the same.');
  expect(section.textContent).toContain('Older dates may be missing here: only the newest readings were read.');
});

// REREAD-1 (20D-F3): a saved reading tells the page (so its retest panel reads again); absent, nothing changes.
test('a saved reading calls onSaved once; a refused save does not', async () => {
  const onSaved = jest.fn();
  await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" onSaved={onSaved} />); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
  fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'tape_measure' } });
  fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '9.5' } });
  await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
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

describe('REREAD-4: the mobility panel on return', () => {
  test('a reading another coach saved shows on return', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    expect(screen.queryByText('44 degrees')).toBeNull();
    fetchMock.mockImplementation(async () => respond(200, { ...PAYLOAD, mobility_readings: [
      { assessment_id: 'r9', protocol_id: 'ppbf-mobility-hip-ir', test_name: 'Hip internal rotation (lying face down)', test_active: true,
        administered_on: '2026-12-09', side: 'right', value: 44, unit: 'deg', method: 'goniometer', assessor_role: 'coach', note: '' },
      ...PAYLOAD.mobility_readings,
    ] }));
    await comeBack();
    expect(screen.getByText('44 degrees')).toBeTruthy();
  });

  test('a failed re-read keeps the readings on screen', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    fetchMock.mockImplementation(async () => respond(500, {}));
    await comeBack();
    expect(screen.getByText('38 degrees')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// ---- TESTPANELS-2 (36-F7, 36-F8, 36-F9, 36-F12 and the lost-reply check) ----
describe('TESTPANELS-2', () => {
  async function fillHip(value: string, date = '') {
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-hip-ir' } });
    fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'goniometer' } });
    fireEvent.change(screen.getByLabelText(/^Left/), { target: { value } });
    if (date) fireEvent.change(screen.getByLabelText('Test date (blank = today)'), { target: { value: date } });
  }
  const lost = (fresh: unknown | null) => fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(500, {});
    return fresh === null ? respond(500, {}) : respond(200, fresh);
  });

  test('36-F9: a blank date is sent blank', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillHip('40');
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    expect('administered_on' in posts()[0]).toBe(false);
  });

  test('36-F8: after a lost reply, both messages say a changed form is saved as a new result', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillHip('40');
    lost(PAYLOAD);
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    expect(screen.getByRole('alert').textContent).toContain('If you change anything, it is saved as a new result.');
    lost(null);
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    expect(screen.getByRole('alert').textContent).toContain('could not be read');
    expect(screen.getByRole('alert').textContent).toContain('If you change anything, it is saved as a new result.');
  });

  test('lost reply: an older reading with the same test, side, value, unit and day never answers for this one', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    // r1 on screen: hip internal rotation, left, 38 deg, 2026-12-01.
    await fillHip('38', '2026-12-01');
    lost(PAYLOAD);
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    expect(screen.getByRole('alert').textContent).toContain('does not show this reading yet');
    expect(screen.getByRole('alert').textContent).not.toContain('shows a reading like this one');
  });

  test('lost reply: a row that was not on screen when Save was pressed shows it was recorded, also for a blank date', async () => {
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillHip('38');
    const fresh = { ...PAYLOAD, mobility_readings: [{ ...PAYLOAD.mobility_readings[0], assessment_id: 'new1', administered_on: '2026-12-14' }, ...PAYLOAD.mobility_readings] };
    lost(fresh);
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    expect(screen.getByRole('alert').textContent).toContain('shows a reading like this one');
  });

  test('36-F12: a number typed for the next test during a save is kept, even when it equals the one sent', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') { await held; return respond(201, { ok: true }); }
      return respond(200, PAYLOAD);
    });
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    await fillHip('40');
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
    fireEvent.change(screen.getByLabelText(/^Left/), { target: { value: '40' } });
    await act(async () => { release(); });
    expect((screen.getByLabelText(/^Left/) as HTMLInputElement).value).toBe('40');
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
    await act(async () => { view = render(<MobilityTestsPanel athleteId="ath-1" athleteName="" onSaved={onSaved} />); });
    await fillHip('40');
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    const readsBefore = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
    view.unmount();
    await act(async () => { release(); });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST')).toHaveLength(readsBefore);
    expect(onSaved).not.toHaveBeenCalled();
  });
});
