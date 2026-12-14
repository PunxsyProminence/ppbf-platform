/**
 * @jest-environment jsdom
 */

/*
 * TESTREC-1 (PR b, D1: an AI decision under Jason's 2026-12-11 words): the panel for the imported
 * physical tests. A result is shown as value, unit and date only; the unit is the test's; a test the
 * gym has not loaded has no box.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import ImportedTestsPanel, { type ImportedResultInfo, type ImportedTestInfo } from './ImportedTestsPanel';

const TESTS: ImportedTestInfo[] = [
  { protocol_id: 'PP-T17', name: 'Sum of 7 skinfolds', summary: 'Same practitioner, same calipers.', unit: 'mm', max: 500, loaded: true },
  { protocol_id: 'PP-T22', name: 'Drop jump RSI', summary: 'Step off a box.', unit: 'm/s', max: 10, entry_note: 'Enter jump height divided by ground contact time, in m/s.', loaded: true },
  { protocol_id: 'PP-T29', name: '30-15 IFT', summary: 'Shuttle course.', unit: 'km/h', max: 30, loaded: false },
];
const RESULTS: ImportedResultInfo[] = [
  { assessment_id: 'r1', protocol_id: 'PP-T22', protocol_version: 1, test_name: 'Drop jump RSI', administered_on: '2026-12-01', value: 1.93, unit: 'm/s' },
];

let fetchMock: jest.Mock;
let postResponse: { status: number; body: unknown };
const onSaved = jest.fn(async () => {});

function renderPanel(over: Partial<React.ComponentProps<typeof ImportedTestsPanel>> = {}) {
  return render(
    <ImportedTestsPanel athleteId="ath-1" athleteName="Ana Boxer" tests={TESTS} results={RESULTS} truncated={false} unavailable={false} onSaved={onSaved} {...over} />,
  );
}
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');

beforeEach(() => {
  onSaved.mockClear();
  postResponse = { status: 201, body: { ok: true } };
  fetchMock = jest.fn(async () => ({ ok: postResponse.status < 400, status: postResponse.status, json: async () => postResponse.body }) as Response);
  global.fetch = fetchMock as unknown as typeof fetch;
});

test('imported test: a loaded test shows its protocol text and the number box in its own unit; an unloaded one has no box', () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  expect(document.body.textContent).toContain('Same practitioner, same calipers.');
  expect(screen.getByLabelText('Result (mm)')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T22' } });
  expect(screen.getByLabelText('Result (m/s)')).toBeTruthy();
  expect(Array.from(screen.getByLabelText('Test').querySelectorAll('option')).map((o) => o.textContent)).not.toContain('30-15 IFT');
  expect(document.body.textContent).toContain('30-15 IFT: not loaded for this gym.');
});

test('imported test: saving sends the protocol, the number and the date, no unit, then tells the page to read again', async () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
  fireEvent.change(screen.getByLabelText('Test date (blank = today)'), { target: { value: '2026-12-01' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect(posts()).toHaveLength(1);
  expect(JSON.parse(posts()[0][1].body)).toEqual({ kind: 'imported_test', athlete_id: 'ath-1', protocol_id: 'PP-T17', value: 88.5, administered_on: '2026-12-01', request_key: expect.any(String) });
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status').textContent).toBe('Result saved.');
});

test('imported test: an empty box or no test sends nothing', async () => {
  renderPanel();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect(screen.getByRole('alert').textContent).toBe('Choose a test.');
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect(screen.getByRole('alert').textContent).toBe('Enter the result in mm.');
  expect(posts()).toHaveLength(0);
});

test('imported test: a refusal shows the server\'s words and a failed save is not shown as saved', async () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '900' } });
  postResponse = { status: 400, body: { error: 'That number looks like a typing slip. Enter it in mm, above 0 and up to 500.' } };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect(screen.getByRole('alert').textContent).toContain('typing slip');
  expect(onSaved).not.toHaveBeenCalled();
  postResponse = { status: 500, body: {} };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  // TESTPANELS-1: a 500 may have saved, so it is "not known", never "not saved".
  expect(screen.getByRole('alert').textContent).toContain('Not known whether this saved.');
  expect(screen.getByRole('alert').textContent).not.toContain('Not saved');
});

test('imported test: a saved result shows its value, unit and date only, with no total, change or judgment', () => {
  renderPanel();
  const items = Array.from(document.querySelectorAll('li')).map((li) => li.textContent);
  expect(items).toContain('December 1, 2026: 1.93 m/s');
  expect(document.body.textContent).not.toMatch(/average|total|better|worse|best|change|than|normal|healthy|risk/i);
});

test('imported test: no results, a cut list and an unreadable list each say so', () => {
  const { unmount } = renderPanel({ results: [] });
  expect(document.body.textContent).toContain('No results recorded yet.');
  unmount();
  const second = renderPanel({ truncated: true });
  expect(document.body.textContent).toContain('Older results may exist and are not shown here.');
  second.unmount();
  renderPanel({ unavailable: true });
  expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
});

test('imported test: a gym with none of the three loaded says so and offers no form', () => {
  renderPanel({ tests: TESTS.map((t) => ({ ...t, loaded: false })) });
  expect(document.body.textContent).toContain('None of these tests is loaded for this gym.');
  expect(screen.queryByRole('button', { name: 'Save result' })).toBeNull();
});

test('imported test: a test whose protocol allows two ways to get the number says which one the box takes', () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T22' } });
  expect(document.body.textContent).toContain('Enter jump height divided by ground contact time, in m/s.');
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  expect(document.body.textContent).not.toContain('ground contact time');
});


// ---- TESTPANELS-2 (36-F8, 36-F9, 36-F12) ----
test('TESTPANELS-2 36-F9: a blank test date is sent blank, never filled from the tablet\'s clock', async () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  const body = JSON.parse(posts()[0][1].body);
  expect('administered_on' in body).toBe(false);
  // The retry after a lost reply sends the same key and still no date.
  postResponse = { status: 500, body: {} };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  const [, ...later] = posts().map(([, init]) => JSON.parse(init.body));
  expect(later.every((b) => !('administered_on' in b))).toBe(true);
});

test('TESTPANELS-2 36-F8: after a lost reply the panel says a changed form is saved as a new result', async () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
  postResponse = { status: 500, body: {} };
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect(screen.getByRole('alert').textContent).toContain('records it only if the first try did not. If you change anything, it is saved as a new result.');
});

test('TESTPANELS-2 36-F12: a number typed for the next test during a save is kept, even when it equals the one sent', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') await held;
    return ({ ok: true, status: 201, json: async () => ({ ok: true }) }) as Response;
  });
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '10' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T22' } });
  fireEvent.change(screen.getByLabelText('Result (m/s)'), { target: { value: '10' } });
  await act(async () => { release(); });
  expect((screen.getByLabelText('Result (m/s)') as HTMLInputElement).value).toBe('10');
});

test('TESTPANELS-2 36-F12: with the same test still chosen, the number sent is cleared as before', async () => {
  renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '10' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  expect((screen.getByLabelText('Result (mm)') as HTMLInputElement).value).toBe('');
});

test('TESTPANELS-2 36-F7: a save that finishes after the panel is gone tells nobody to read again', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') await held;
    return ({ ok: true, status: 201, json: async () => ({ ok: true }) }) as Response;
  });
  const view = renderPanel();
  fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
  fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '10' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
  view.unmount();
  await act(async () => { release(); });
  expect(onSaved).not.toHaveBeenCalled();
});
