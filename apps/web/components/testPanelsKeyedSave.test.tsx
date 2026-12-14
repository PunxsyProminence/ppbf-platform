/**
 * @jest-environment jsdom
 */

/*
 * TESTPANELS-1 (5D-F2, 5D-F5, 5D-F6): the three test panels send one request key per press of save and
 * send it again on a retry; a lost reply is "not known", never "not saved"; text typed while a save runs
 * survives it; a number belongs to the test and unit it was typed for.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import AthleticismTestsPanel from './AthleticismTestsPanel';
import ImportedTestsPanel, { type ImportedTestInfo } from './ImportedTestsPanel';
import MobilityTestsPanel from './MobilityTestsPanel';
import { gymDayIso } from '@/src/lib/gymTime';

const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;

const MOBILITY = {
  mobility_tests: [
    { protocol_id: 'ppbf-mobility-knee-to-wall', name: 'Knee-to-wall', how: 'x', equipment: '', active: true, usual_unit: 'cm' },
    { protocol_id: 'ppbf-mobility-hip-ir', name: 'Hip internal rotation', how: 'y', equipment: '', active: true, usual_unit: 'deg' },
  ],
  mobility_methods: [{ id: 'tape_measure', label: 'Tape' }],
  mobility_units: [{ id: 'deg', label: 'degrees' }, { id: 'cm', label: 'cm' }],
  mobility_readings: [] as unknown[],
  mobility_readings_truncated: false,
};
const TIMED = {
  timed_protocols: [
    { protocol_id: 'ppbf-sprint-10m', name: '10-m sprint', summary: 's', equipment: 'e', sided: false, best_of: 3, max_seconds: 30 },
    { protocol_id: 'ppbf-shuttle-4x10m', name: 'Shuttle', summary: 's', equipment: 'e', sided: false, best_of: 1, max_seconds: 60 },
  ],
  timing_methods: [{ id: 'stopwatch', label: 'Stopwatch' }],
  history: [] as unknown[],
  history_truncated: false,
};

let fetchMock: jest.Mock;
let postHandler: (n: number) => Promise<Response>;
let readBody: unknown;
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
const reads = () => fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;

beforeEach(() => {
  let n = 0;
  postHandler = async () => respond(201, { ok: true });
  fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST' ? postHandler(++n) : respond(200, readBody)));
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByText(name)); });
}

describe('mobility panel', () => {
  async function fill() {
    readBody = MOBILITY;
    await act(async () => { render(<MobilityTestsPanel athleteId="ath-1" athleteName="" />); });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-knee-to-wall' } });
    fireEvent.change(screen.getByLabelText('How it was measured'), { target: { value: 'tape_measure' } });
    fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '9.5' } });
  }

  test('a lost reply says it is not known, reads again, and the retry sends the same key', async () => {
    await fill();
    postHandler = async () => { throw new Error('network'); };
    await click('Save mobility reading');
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Not known whether this saved');
    expect(alert).toContain('does not show this reading yet');
    expect(alert).not.toContain('Not saved');
    expect(reads()).toBeGreaterThanOrEqual(2); // the mount read and the re-read
    expect((screen.getByLabelText('Left (cm)') as HTMLInputElement).value).toBe('9.5'); // numbers kept

    postHandler = async () => respond(201, { ok: true });
    await click('Save mobility reading');
    const [first, second] = posts();
    expect(second.request_key).toBe(first.request_key);
    expect(screen.getByRole('status').textContent).toContain('recorded once');
  });

  test('when the re-read shows the reading, it says so and still does not say "saved" or "not saved"', async () => {
    await fill();
    postHandler = async () => {
      readBody = { ...MOBILITY, mobility_readings: [{ assessment_id: 'a1', protocol_id: 'ppbf-mobility-knee-to-wall', test_name: 'Knee-to-wall', test_active: true,
        administered_on: gymDayIso() as string, side: 'left', value: 9.5, unit: 'cm', method: 'tape_measure', assessor_role: 'coach', note: '', recorded_at: '2026-12-13T00:00:00.000Z' }] };
      return respond(500, {});
    };
    await click('Save mobility reading');
    expect(screen.getByRole('alert').textContent).toContain('shows a reading like this one');
  });

  test('a new press of save with other numbers gets a new key; a refusal drops the key', async () => {
    await fill();
    postHandler = async () => respond(400, { error: 'Enter each reading in cm, from 0 to 60.' });
    await click('Save mobility reading');
    postHandler = async () => respond(201, { ok: true });
    await click('Save mobility reading'); // a 4xx wrote nothing: the next press is a new save
    fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '10' } });
    await click('Save mobility reading');
    const keys = posts().map((p) => p.request_key);
    expect(new Set(keys).size).toBe(3);
  });

  test('a blank date stays blank (TESTPANELS-2, 36-F9): a retry after gym midnight sends the same key and still no date, so the server finds its own row', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-13T20:00:00-05:00'), doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'nextTick'] });
    try {
      await fill();
      postHandler = async () => { throw new Error('network'); };
      await click('Save mobility reading');
      jest.setSystemTime(new Date('2026-12-14T00:30:00-05:00'));
      postHandler = async () => respond(201, { ok: true });
      await click('Save mobility reading');
      const [a, b] = posts();
      // The tablet's clock is never sent; the server's day is stored by the first try and the
      // retry finds it by the key (assessmentRequestKey.pg.test.ts).
      expect('administered_on' in a).toBe(false);
      expect('administered_on' in b).toBe(false);
      expect(b.request_key).toBe(a.request_key);
    } finally {
      jest.useRealTimers();
    }
  });

  test('adding a test to the gym list in between does not drop the pending key', async () => {
    await fill();
    postHandler = async () => { throw new Error('network'); };
    await click('Save mobility reading');
    postHandler = async () => respond(201, { ok: true });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Wrist extension' } });
    fireEvent.change(screen.getByLabelText('How it is done'), { target: { value: 'Palm flat' } });
    await click('Add test');
    await click('Save mobility reading');
    const saves = posts().filter((p) => p.kind === 'mobility_readings');
    expect(saves[1].request_key).toBe(saves[0].request_key);
  });

  test('"recorded once" is not said after an edited, unrelated save', async () => {
    await fill();
    postHandler = async () => { throw new Error('network'); };
    await click('Save mobility reading');
    postHandler = async () => respond(201, { ok: true });
    fireEvent.change(screen.getByLabelText('Left (cm)'), { target: { value: '12' } }); // another save, new key
    await click('Save mobility reading');
    expect(screen.getByRole('status').textContent).toBe('Mobility reading saved.');
  });

  test('numbers typed while a save runs survive its success; what was sent is cleared', async () => {
    await fill();
    let release: () => void = () => {};
    postHandler = () => new Promise((resolve) => { release = () => resolve(respond(201, { ok: true })); });
    await act(async () => { fireEvent.click(screen.getByText('Save mobility reading')); });
    fireEvent.change(screen.getByLabelText('Right (cm)'), { target: { value: '7' } });
    await act(async () => { release(); });
    expect((screen.getByLabelText('Left (cm)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Right (cm)') as HTMLInputElement).value).toBe('7');
  });

  test('changing the test or the unit clears the typed numbers, not the note', async () => {
    await fill();
    fireEvent.change(screen.getByLabelText('Note (optional, staff only)'), { target: { value: 'warm' } });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-mobility-hip-ir' } });
    expect((screen.getByLabelText('Left (degrees)') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Left (degrees)'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'cm' } });
    expect((screen.getByLabelText('Left (cm)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Note (optional, staff only)') as HTMLInputElement).value).toBe('warm');
  });
});

describe('speed panel', () => {
  async function fill() {
    readBody = TIMED;
    await act(async () => { render(<AthleticismTestsPanel athleteId="ath-1" athleteName="" />); });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-sprint-10m' } });
    fireEvent.change(screen.getByLabelText('How it was timed'), { target: { value: 'stopwatch' } });
    fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value: '2.1' } });
  }

  test('a 500 is not known, never "not saved"; the retry sends the same key and says recorded once', async () => {
    await fill();
    postHandler = async () => respond(500, {});
    await click('Save time');
    expect(screen.getByRole('alert').textContent).toContain('Not known whether this saved');
    expect(screen.getByRole('alert').textContent).not.toContain('Not saved');
    postHandler = async () => respond(201, { ok: true });
    await click('Save time');
    const [a, b] = posts();
    expect(b.request_key).toBe(a.request_key);
    expect(screen.getByRole('status').textContent).toBe('Time saved. It is recorded once.');
  });

  test('a time typed while a save runs survives; changing the test clears the typed time', async () => {
    await fill();
    fireEvent.change(screen.getByLabelText('Note (optional, staff only)'), { target: { value: 'indoor' } });
    let release: () => void = () => {};
    postHandler = () => new Promise((resolve) => { release = () => resolve(respond(201, { ok: true })); });
    await act(async () => { fireEvent.click(screen.getByText('Save time')); });
    fireEvent.change(screen.getByLabelText('Note (optional, staff only)'), { target: { value: 'indoor, cold' } });
    await act(async () => { release(); });
    expect((screen.getByLabelText('Time, best of 3 (seconds)') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Note (optional, staff only)') as HTMLInputElement).value).toBe('indoor, cold');

    fireEvent.change(screen.getByLabelText('Time, best of 3 (seconds)'), { target: { value: '2.2' } });
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'ppbf-shuttle-4x10m' } });
    expect((screen.getByLabelText('Time, one try (seconds)') as HTMLInputElement).value).toBe('');
  });
});

describe('imported panel', () => {
  const TESTS: ImportedTestInfo[] = [
    { protocol_id: 'PP-T17', name: 'Skinfolds', summary: 's', unit: 'mm', max: 500, loaded: true },
    { protocol_id: 'PP-T22', name: 'Drop jump RSI', summary: 's', unit: 'm/s', max: 10, loaded: true },
  ];
  const onSaved = jest.fn(async () => {});
  const mount = () => render(
    <ImportedTestsPanel athleteId="ath-1" athleteName="" tests={TESTS} results={[]} truncated={false} unavailable={false} onSaved={onSaved} />,
  );

  test('a lost reply is not known; the retry carries the same key; a changed number gets a new one', async () => {
    mount();
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
    fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
    postHandler = async () => { throw new Error('network'); };
    await click('Save result');
    expect(screen.getByRole('alert').textContent).toContain('Not known whether this saved');
    expect(screen.getByRole('alert').textContent).not.toContain('Not saved');
    expect(onSaved).toHaveBeenCalled(); // the list is read again
    postHandler = async () => respond(201, { ok: true });
    await click('Save result');
    fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '90' } });
    await click('Save result');
    const [a, b, c] = posts();
    expect(b.request_key).toBe(a.request_key);
    expect(c.request_key).not.toBe(a.request_key);
  });

  test('a number typed while the save runs survives; changing the test clears the number', async () => {
    mount();
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T17' } });
    fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '88.5' } });
    let release: () => void = () => {};
    postHandler = () => new Promise((resolve) => { release = () => resolve(respond(201, { ok: true })); });
    await act(async () => { fireEvent.click(screen.getByText('Save result')); });
    fireEvent.change(screen.getByLabelText('Result (mm)'), { target: { value: '91' } });
    await act(async () => { release(); });
    expect((screen.getByLabelText('Result (mm)') as HTMLInputElement).value).toBe('91');
    fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'PP-T22' } });
    expect((screen.getByLabelText('Result (m/s)') as HTMLInputElement).value).toBe('');
  });
});
