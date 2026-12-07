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
  expect(screen.getByText(/Left:/).textContent).toContain('Dec');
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
    unit: 'cm', readings: [{ side: 'left', value: 9.5 }], note: '',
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
