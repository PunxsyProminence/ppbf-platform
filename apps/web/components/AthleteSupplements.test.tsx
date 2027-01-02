/**
 * @jest-environment jsdom
 */

/*
 * The athlete's "Supplements" part of the Food and supplements card (NUTRI-1 PR 9, lane S2b; docs/current/NUTRI1_PLAN.md 4.3). Pinned: the empty state, the form in the plan's
 * order, the Long Road list offering only rows with a dose, a pick filling Product and showing the Long Road dose (information, source named) with "Use this dose", editing
 * Product clearing the pick but never the typed Dose, a typed product never matched to a row, what is sent and shown after Save ("Not reported" for blanks, the Long Road dose
 * beside a picked entry), Fix saving a NEW row through corrects_use_id in place, the chart-unavailable line, the failed first read with no form, a coach-written entry's
 * "Corrected by your coach" and "See what you wrote", an entry that does not say who wrote it refused, a 409 re-pointing the form at the successor with the typing kept, a
 * refusal keeping the typing, a saved-but-unreadable answer saying Saved, and one POST per double tap.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { gymDayIso } from '@/src/lib/gymTime';
import {
  ADD_LABEL,
  BATCH_LABEL,
  CHART_UNAVAILABLE_LINE,
  DOSE_LABEL,
  ENDED_LABEL,
  LONG_ROAD_DOSE_LINE,
  NOT_REPORTED,
  NO_SUPPLEMENTS_LINE,
  PICK_LABEL,
  PRODUCT_LABEL,
  SAVE_LABEL,
  STARTED_LABEL,
  SUPPLEMENT_NOTE_LABEL,
  USE_THIS_DOSE_LABEL,
  WHEN_LABEL,
} from '@/src/shared/nutritionLogLines';


import AthleteSupplements from './AthleteSupplements';
import type { OwnPlanRead } from './useOwnNutritionPlan';

const TODAY = gymDayIso(new Date()) as string;

type Entry = Record<string, unknown>;
const entry = (id: string, over: Entry = {}): Entry => ({
  use_id: id, product: 'Creatine monohydrate', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: null, timing: null, note: null, long_road_pick: null,
  supersedes_use_id: null, written_by: 'athlete', written_at: '2026-11-01T15:00:00.000Z', athlete_version: null, ...over,
});

const CHART = {
  supplement_table: {
    available: true,
    columns: ['Supplement', 'Evidence', 'Boxing relevance', 'Dosing', 'Practical notes'],
    rows: [
      { supplement: 'Creatine monohydrate', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–5 g/day', practical_notes: 'x' },
      { supplement: 'Caffeine', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–6 mg/kg, 45–60 min pre-competition', practical_notes: 'x' },
      { supplement: 'Everything else, check with your coach first, please read this', evidence: '', boxing_relevance: '', dosing: '—', practical_notes: '' },
    ],
  },
};

const doseRow = (useId: string, over: Record<string, unknown> = {}) => ({
  dose_id: `d-${useId}`, use_id: useId, amount: 4, unit: 'g', per: 'day', split: false, written_by: 'athlete', written_at: '2026-12-19T15:00:00.000Z', check: { status: 'inside', line: 'Inside the Long Road range. This compares numbers; it is not advice to take it.' }, ...over,
});
const DOSE_AFTER_POST = doseRow('u-1', { amount: 5, check: { status: 'outside', line: 'Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.' } });

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

/** GET supplements -> entries; GET nutrition-information -> `chart` (or a failure); POST -> onPost. */
function routes(entries: Entry[], onPost: (body: Record<string, unknown>) => Response | Promise<Response> = () => respond(500, {}), chart: unknown | null = CHART, doses: unknown[] | null = []) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/supplement-doses')) {
      if (init?.method === 'POST') return respond(200, { dose: DOSE_AFTER_POST, long_road: null });
      return doses === null ? respond(500, {}) : respond(200, { doses, long_road: null, more: false });
    }
    if (init?.method === 'POST') return onPost(JSON.parse(String(init.body)));
    if (String(url).includes('/nutrition-information')) return chart === null ? respond(500, {}) : respond(200, chart);
    return respond(200, { entries, more: false });
  });
}
async function ready() {
  const view = render(<AthleteSupplements isAdult />);
  await screen.findByTestId('supplements-part');
  // The chart read lands on its own.
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/nutrition-information'))).toBe(true));
  await act(async () => { await Promise.resolve(); });
  return view;
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);

test('the "who can see this" line: once above the part for an athlete not known to be an adult, naming no parent as a reader; never for an adult', async () => {
  routes([]);
  const youth = render(<AthleteSupplements isAdult={false} />);
  await screen.findByTestId('supplements-part');
  const lines = youth.container.querySelectorAll('[data-seen-by-line]');
  expect(lines).toHaveLength(1);
  expect(lines[0].textContent).toBe('Your coaches and the gym office can read what you save here. A parent cannot see it in the app yet.');
  expect(lines[0].compareDocumentPosition(screen.getByText(NO_SUPPLEMENTS_LINE)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  youth.unmount();
  const adult = render(<AthleteSupplements isAdult />);
  await screen.findByTestId('supplements-part');
  expect(adult.container.querySelectorAll('[data-seen-by-line]')).toHaveLength(0);
});

test('with nothing saved: "No supplements logged" and "Add", no form', async () => {
  routes([]);
  await ready();
  expect(screen.getByText(NO_SUPPLEMENTS_LINE)).toBeTruthy();
  expect(screen.getByRole('button', { name: ADD_LABEL })).toBeTruthy();
  expect(screen.queryByTestId('supplement-form')).toBeNull();
});

test('"Add" opens the form in the plan\'s order; only today is filled in; the list offers the rows WITH a dose, not "Everything else"', async () => {
  routes([]);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  const form = within(screen.getByTestId('supplement-form'));
  const labels = [...screen.getByTestId('supplement-form').querySelectorAll('label')].map((label) => label.textContent);
  expect(labels).toEqual([PICK_LABEL, PRODUCT_LABEL, DOSE_LABEL, WHEN_LABEL, BATCH_LABEL, STARTED_LABEL, ENDED_LABEL, SUPPLEMENT_NOTE_LABEL]);
  const options = [...(field(PICK_LABEL) as unknown as HTMLSelectElement).options].map((option) => option.value);
  expect(options).toEqual(['', 'Creatine monohydrate', 'Caffeine']);
  expect(field(PRODUCT_LABEL).value).toBe('');
  expect(field(DOSE_LABEL).value).toBe('');
  expect(field(STARTED_LABEL).value).toBe(TODAY);
  expect(field(ENDED_LABEL).value).toBe('');
  expect(form.getByRole('button', { name: SAVE_LABEL })).toBeTruthy();
});

test('a pick fills Product and shows the Long Road dose as written with its source and "Use this dose"; the copy fills Dose; editing Product clears the pick but never a typed Dose', async () => {
  routes([]);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PICK_LABEL), { target: { value: 'Caffeine' } });
  expect(field(PRODUCT_LABEL).value).toBe('Caffeine');
  const info = within(screen.getByTestId('long-road-dose'));
  expect(info.getByText(`${LONG_ROAD_DOSE_LINE}: 3–6 mg/kg, 45–60 min pre-competition`)).toBeTruthy();
  expect(field(DOSE_LABEL).value).toBe('');
  fireEvent.click(info.getByRole('button', { name: USE_THIS_DOSE_LABEL }));
  expect(field(DOSE_LABEL).value).toBe('3–6 mg/kg, 45–60 min pre-competition');
  fireEvent.change(field(DOSE_LABEL), { target: { value: 'my own words' } });
  fireEvent.change(field(PRODUCT_LABEL), { target: { value: 'Caffeine gum' } });
  expect(screen.queryByTestId('long-road-dose')).toBeNull();
  expect((field(PICK_LABEL) as unknown as HTMLSelectElement).value).toBe('');
  expect(field(DOSE_LABEL).value).toBe('my own words');
});

test('a typed product is never matched to a row, even when the words agree: no dose information, no pick sent', async () => {
  routes([], () => respond(200, { entry: entry('u-1', { product: 'Caffeine', dose_text: null }) }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PRODUCT_LABEL), { target: { value: 'Caffeine' } });
  expect(screen.queryByTestId('long-road-dose')).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]).not.toHaveProperty('long_road_pick');
});

test('Save sends only what was filled (trimmed) with today as the start; the saved entry shows "Not reported" for blanks and the picked row\'s Long Road dose beside it', async () => {
  routes([], () => respond(200, { entry: entry('u-1', { product: 'Caffeine', long_road_pick: 'Caffeine', dose_text: '200 mg', timing: 'before', started_on: TODAY }) }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PICK_LABEL), { target: { value: 'Caffeine' } });
  fireEvent.change(field(DOSE_LABEL), { target: { value: '  200 mg  ' } });
  fireEvent.change(field(WHEN_LABEL), { target: { value: 'before' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(screen.getByTestId('supplement-entry')).toBeTruthy());
  expect(posts()[0]).toEqual({ product: 'Caffeine', dose_text: '200 mg', timing: 'before', long_road_pick: 'Caffeine', started_on: TODAY });
  const saved = within(screen.getByTestId('supplement-entry'));
  expect(saved.getByText(`${PRODUCT_LABEL}: Caffeine`)).toBeTruthy();
  expect(saved.getByText(`${DOSE_LABEL}: 200 mg`)).toBeTruthy();
  expect(saved.getByText(`${LONG_ROAD_DOSE_LINE}: 3–6 mg/kg, 45–60 min pre-competition`)).toBeTruthy();
  expect(saved.getByText(`${WHEN_LABEL}: Before training`)).toBeTruthy();
  expect(saved.getByText(`${BATCH_LABEL}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(saved.getByText(`${ENDED_LABEL}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(saved.getByText(`${SUPPLEMENT_NOTE_LABEL}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(screen.getByText('Saved.')).toBeTruthy();
});

test('Fix opens the form with what was saved, sends the whole entry with corrects_use_id, and the new row replaces the shown one in place', async () => {
  const first = entry('u-1', { product: 'Creatine monohydrate', dose_text: '3 g', timing: 'after', batch_number: 'B1', ended_on: '2026-11-09', note: 'with water' });
  routes([first], () => respond(200, { entry: entry('u-2', { product: 'Creatine monohydrate', dose_text: '5 g', timing: 'after', batch_number: 'B1', ended_on: '2026-11-09', note: 'with water', supersedes_use_id: 'u-1' }) }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  expect(field(DOSE_LABEL).value).toBe('3 g');
  expect(field(ENDED_LABEL).value).toBe('2026-11-09');
  fireEvent.change(field(DOSE_LABEL), { target: { value: '5 g' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(screen.getByText(`${DOSE_LABEL}: 5 g`)).toBeTruthy());
  expect(posts()[0]).toEqual({ product: 'Creatine monohydrate', batch_number: 'B1', dose_text: '5 g', note: 'with water', timing: 'after', started_on: '2026-11-01', ended_on: '2026-11-09', corrects_use_id: 'u-1' });
  expect(screen.getAllByTestId('supplement-entry')).toHaveLength(1);
});

test('when the chart cannot be read: one line says so, there is no picker and no dose line, and the athlete can still add by typing', async () => {
  routes([], () => respond(200, { entry: entry('u-1', { product: 'Zinc' }) }), null);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  expect(screen.getByTestId('chart-unavailable').textContent).toBe(CHART_UNAVAILABLE_LINE);
  expect(screen.queryByLabelText(PICK_LABEL)).toBeNull();
  fireEvent.change(field(PRODUCT_LABEL), { target: { value: 'Zinc' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(posts()).toHaveLength(1));
});

test('a first read that fails says so with "Try again: Supplements" and NO form; trying again loads it', async () => {
  fetchMock.mockImplementation(async (url: string) => (String(url).includes('/nutrition-information') ? respond(200, CHART) : respond(500, {})));
  render(<AthleteSupplements isAdult />);
  expect(await screen.findByText('Couldn\'t load your supplements.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: ADD_LABEL })).toBeNull();
  routes([entry('u-1', { product: 'Zinc' })]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again: Supplements' })); });
  expect(await screen.findByText(`${PRODUCT_LABEL}: Zinc`)).toBeTruthy();
});

test('an entry a COACH wrote says "Corrected by your coach on <date>" with "See what you wrote" (the athlete\'s own earlier words); an athlete entry never says Corrected', async () => {
  routes([
    entry('c-1', { product: 'Coach product', written_by: 'staff', athlete_version: { product: 'My product', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: null, timing: null, note: null, long_road_pick: null } }),
    entry('a-1', { product: 'Mine' }),
  ]);
  await ready();
  expect(screen.getAllByTestId('corrected-by-coach')).toHaveLength(1);
  expect(screen.queryByTestId('what-you-wrote')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what you wrote' }));
  expect(within(screen.getByTestId('what-you-wrote')).getByText(`${PRODUCT_LABEL}: My product`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide what you wrote' }));
  expect(screen.queryByTestId('what-you-wrote')).toBeNull();
});

test('an entry that does not say who wrote it, or says something unreadable, fails the read: never shown as the athlete\'s own', async () => {
  const { written_by: _drop, ...noWriter } = entry('x-1');
  void _drop;
  fetchMock.mockImplementation(async (url: string) => (String(url).includes('/nutrition-information') ? respond(200, CHART) : respond(200, { entries: [noWriter], more: false })));
  render(<AthleteSupplements isAdult />);
  expect(await screen.findByText('Couldn\'t load your supplements.')).toBeTruthy();
  expect(screen.queryByText(/Creatine/)).toBeNull();
});

test('a refused save shows the server\'s words and keeps what was typed', async () => {
  routes([], () => respond(400, { error: 'product is required.' }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(BATCH_LABEL), { target: { value: 'B-77' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  expect((await screen.findByRole('alert')).textContent).toBe('product is required.');
  expect(field(BATCH_LABEL).value).toBe('B-77');
});

test('after a 409 the entry that REPLACED the one being fixed is shown ("Saved now:") with its writer line before the next Save; Save waits for it; the typing is kept', async () => {
  let current: Entry[] = [entry('u-1', { dose_text: '3 g' })];
  let release: (value: Response) => void = () => undefined;
  let held = false;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === 'POST') {
      current = [entry('u-2', { product: 'Coach product', dose_text: '4 g', supersedes_use_id: 'u-1', written_by: 'staff' })];
      held = true;
      return Promise.resolve(respond(409, { error: 'This entry was already corrected. Reload it and correct the newest one.' }));
    }
    if (u.includes('/nutrition-information')) return Promise.resolve(respond(200, CHART));
    if (held) return new Promise<Response>((resolve) => { release = resolve; });
    return Promise.resolve(respond(200, { entries: current, more: false }));
  });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  fireEvent.change(field(DOSE_LABEL), { target: { value: '5 g' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await screen.findByRole('alert');
  expect((screen.getByRole('button', { name: SAVE_LABEL }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { release(respond(200, { entries: current, more: false })); });
  const region = screen.getByTestId('winning-entry-region');
  expect(region.getAttribute('role')).toBe('status');
  expect(region.contains(await screen.findByTestId('winning-entry'))).toBe(true);
  const winning = within(await screen.findByTestId('winning-entry'));
  expect(winning.getByText('Saved now:')).toBeTruthy();
  expect(winning.getByText(`${PRODUCT_LABEL}: Coach product`)).toBeTruthy();
  expect(winning.getByText(`${DOSE_LABEL}: 4 g`)).toBeTruthy();
  expect(winning.getByTestId('corrected-by-coach').textContent).toMatch(/^Corrected by your coach on /);
  expect(winning.getByText('Save will replace this with what you typed here.')).toBeTruthy();
  expect(field(DOSE_LABEL).value).toBe('5 g');
  expect((screen.getByRole('button', { name: SAVE_LABEL }) as HTMLButtonElement).disabled).toBe(false);
});

test('409 on a Fix of an entry since replaced: the form is re-pointed at the entry that replaced it, the typing kept, and the next Save corrects THAT one', async () => {
  let current: Entry[] = [entry('u-1', { dose_text: '3 g' })];
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.corrects_use_id === 'u-1') {
        current = [entry('u-2', { dose_text: '4 g', supersedes_use_id: 'u-1' })];
        return respond(409, { error: 'This entry was already corrected. Reload it and correct the newest one.' });
      }
      return respond(200, { entry: entry('u-3', { dose_text: '5 g', supersedes_use_id: 'u-2' }) });
    }
    return String(url).includes('/nutrition-information') ? respond(200, CHART) : respond(200, { entries: current, more: false });
  });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  fireEvent.change(field(DOSE_LABEL), { target: { value: '5 g' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/already corrected/);
  await act(async () => { await Promise.resolve(); });
  expect(field(DOSE_LABEL).value).toBe('5 g');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]).toMatchObject({ dose_text: '5 g', corrects_use_id: 'u-2' });
});

test('409 on a Fix when the entry was corrected TWICE (nothing in the list points at it): the athlete is told, the typed words stay, Save is off, and closing then pressing Fix on the entry as it shows works', async () => {
  let current: Entry[] = [entry('u-1', { dose_text: '3 g' })];
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      current = [entry('u-3', { dose_text: '4 g', supersedes_use_id: 'u-2' })];
      return respond(409, { error: 'This entry was already corrected. Reload it and correct the newest one.' });
    }
    return String(url).includes('/nutrition-information') ? respond(200, CHART) : respond(200, { entries: current, more: false });
  });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  fireEvent.change(field(DOSE_LABEL), { target: { value: '5 g' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await screen.findByTestId('entry-changed-again');
  expect(field(DOSE_LABEL).value).toBe('5 g');
  expect((screen.getByRole('button', { name: SAVE_LABEL }) as HTMLButtonElement).disabled).toBe(true);
  expect(posts()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByTestId('entry-changed-again')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  expect(field(DOSE_LABEL).value).toBe('4 g');
  expect((screen.getByRole('button', { name: SAVE_LABEL }) as HTMLButtonElement).disabled).toBe(false);
});

test('"Use this dose" is never offered for a dose text longer than the Dose box holds (it would be cut): the text still shows whole', async () => {
  const long = 'x'.repeat(130);
  routes([], undefined, { supplement_table: { available: true, columns: [], rows: [{ supplement: 'Longone', evidence: '', boxing_relevance: '', dosing: long, practical_notes: '' }, { supplement: 'Shortone', evidence: '', boxing_relevance: '', dosing: '3 g', practical_notes: '' }] } });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PICK_LABEL), { target: { value: 'Longone' } });
  expect(screen.getByText(`${LONG_ROAD_DOSE_LINE}: ${long}`)).toBeTruthy();
  expect(screen.queryByRole('button', { name: USE_THIS_DOSE_LABEL })).toBeNull();
  fireEvent.change(field(PICK_LABEL), { target: { value: 'Shortone' } });
  fireEvent.click(screen.getByRole('button', { name: USE_THIS_DOSE_LABEL }));
  expect(field(DOSE_LABEL).value).toBe('3 g');
});

test('a save the server accepted but whose answer cannot be read says Saved and reads again, never "Couldn\'t save"', async () => {
  let gets = 0;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(200, { entry: { use_id: 'u-1' } });
    if (String(url).includes('/nutrition-information')) return respond(200, CHART);
    gets += 1;
    return respond(200, { entries: gets === 1 ? [] : [entry('u-1', { product: 'Zinc' })], more: false });
  });
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PRODUCT_LABEL), { target: { value: 'Zinc' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  expect(await screen.findByText(`${PRODUCT_LABEL}: Zinc`)).toBeTruthy();
  expect(screen.queryByText('Couldn\'t save. Try again.')).toBeNull();
});

test('two taps on Save in one moment send ONE request', async () => {
  routes([], () => respond(200, { entry: entry('u-1', { product: 'Zinc' }) }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  fireEvent.change(field(PRODUCT_LABEL), { target: { value: 'Zinc' } });
  const save = screen.getByRole('button', { name: SAVE_LABEL });
  await act(async () => { fireEvent.click(save); fireEvent.click(save); });
  expect(posts()).toHaveLength(1);
});

test('S3b: each saved entry carries its dose amount control and the server\'s check line verbatim; an entry with no dose offers "Add dose amount"', async () => {
  routes([entry('u-1'), entry('u-2', { product: 'Caffeine', long_road_pick: 'Caffeine' })], undefined, CHART, [doseRow('u-1')]);
  await ready();
  const rows = screen.getAllByTestId('supplement-entry');
  expect(within(rows[0]).getByTestId('dose-check-line').textContent).toBe('Inside the Long Road range. This compares numbers; it is not advice to take it.');
  expect(within(rows[0]).getByRole('button', { name: 'Fix dose amount' })).toBeTruthy();
  expect(within(rows[1]).queryByTestId('dose-check-line')).toBeNull();
  expect(within(rows[1]).getByRole('button', { name: 'Add dose amount' })).toBeTruthy();
  expect(within(rows[1]).getByTestId('ais-caffeine').textContent).toContain('AIS: no more than 200 mg');
});

test('S3b: saving a dose amount shows it with the server\'s check line at once, and the form closes', async () => {
  routes([entry('u-1')], undefined, CHART, []);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } });
  fireEvent.change(screen.getByLabelText('Unit'), { target: { value: 'g' } });
  fireEvent.change(screen.getByLabelText('Per'), { target: { value: 'day' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  expect(await screen.findByText('Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.')).toBeTruthy();
  expect(screen.getByText('Dose amount: 5 g per day')).toBeTruthy();
});

test('S3b: when the dose amounts cannot be read: one line says so and no amount form is offered over unseen doses; the entries still show', async () => {
  routes([entry('u-1')], undefined, CHART, null);
  await ready();
  expect(await screen.findByTestId('doses-failed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add dose amount' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Fix dose amount' })).toBeNull();
  expect(screen.getByText(`${PRODUCT_LABEL}: Creatine monohydrate`)).toBeTruthy();
});

test('S3b: correcting an entry reads the dose amounts again (a dose follows the corrected entry)', async () => {
  routes([entry('u-1', { dose_text: '3 g' })], () => respond(200, { entry: entry('u-2', { dose_text: '5 g', supersedes_use_id: 'u-1' }) }), CHART, [doseRow('u-1')]);
  await ready();
  const dosesReads = () => fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/supplement-doses') && init?.method !== 'POST').length;
  const before = dosesReads();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  fireEvent.change(field(DOSE_LABEL), { target: { value: '5 g' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(dosesReads()).toBe(before + 1));
});

test('it is words only: no calorie, score, band, ready or warning word, and no calculation from body mass', async () => {
  routes([entry('u-1', { product: 'Caffeine', long_road_pick: 'Caffeine', dose_text: '2 mg/kg' })]);
  const view = await ready();
  fireEvent.click(screen.getByRole('button', { name: ADD_LABEL }));
  expect(view.container.textContent).not.toMatch(/calor|kcal|macro|score|band|ready|warning|limit|safe|kg of body|your weight/i);
});

// ---- Step 5: the coach-set supervision words, for an athlete not known to be an adult (NUTRI-2 N2-11a) ----

const planWith = (supervision: { text: string } | null): OwnPlanRead => ({
  state: 'ready',
  plan: { targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null }, supervision },
});

test('step 5: a youth sees the coach\'s supervision words verbatim under the seen-by line; none set reads "No supervision set: ask the coach"; an adult sees neither', async () => {
  routes([]);
  const set = render(<AthleteSupplements isAdult={false} ownPlan={planWith({ text: 'A coach is on the floor for every round.\nNo sparring without me.' })} />);
  await screen.findByTestId('supplements-part');
  expect(screen.getByTestId('supervision-line').textContent).toBe('Supervision your coach set: A coach is on the floor for every round.\nNo sparring without me.');
  const seen = set.container.querySelector('[data-seen-by-line]') as HTMLElement;
  expect(seen.compareDocumentPosition(screen.getByTestId('supervision-line')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  set.unmount();
  const none = render(<AthleteSupplements isAdult={false} ownPlan={planWith(null)} />);
  await screen.findByTestId('supplements-part');
  expect(screen.getByTestId('supervision-line').textContent).toBe('No supervision set: ask the coach');
  none.unmount();
  render(<AthleteSupplements isAdult ownPlan={planWith({ text: 'x' })} />);
  await screen.findByTestId('supplements-part');
  expect(screen.queryByTestId('supervision-line')).toBeNull();
});

test('step 5: an ADULT never sees a supervision line, not even while the age read is still loading: the plan is ready BEFORE the age is known, and the line waits for it (App Overwatch on #2903)', async () => {
  routes([]);
  const view = render(<AthleteSupplements isAdult={false} isAdultKnown={false} ownPlan={planWith(null)} />);
  await screen.findByTestId('supplements-part');
  // Plan ready, age still loading: nothing about supervision, ready or failed.
  expect(screen.queryByTestId('supervision-line')).toBeNull();
  view.rerender(<AthleteSupplements isAdult={false} isAdultKnown={false} ownPlan={{ state: 'failed' } as never} />);
  expect(screen.queryByTestId('supervision-line')).toBeNull();
  // The age answers: an adult, so none, ever.
  view.rerender(<AthleteSupplements isAdult isAdultKnown ownPlan={planWith(null)} />);
  expect(screen.queryByTestId('supervision-line')).toBeNull();
  view.unmount();
  // No answer counts as a minor once the read has FINISHED (the rule is unchanged): the line shows.
  render(<AthleteSupplements isAdult={false} isAdultKnown ownPlan={planWith(null)} />);
  await screen.findByTestId('supplements-part');
  expect(screen.getByTestId('supervision-line').textContent).toBe('No supervision set: ask the coach');
});

test('step 5: when the plan read failed a youth is told in words; while loading, or with no plan passed, nothing', async () => {
  routes([]);
  const failed = render(<AthleteSupplements isAdult={false} ownPlan={{ state: 'failed' }} />);
  await screen.findByTestId('supplements-part');
  expect(screen.getByTestId('supervision-line').textContent).toBe('Supervision isn\'t available right now.');
  failed.unmount();
  const loading = render(<AthleteSupplements isAdult={false} ownPlan={{ state: 'loading' }} />);
  await screen.findByTestId('supplements-part');
  expect(screen.queryByTestId('supervision-line')).toBeNull();
  loading.unmount();
  render(<AthleteSupplements isAdult={false} />);
  await screen.findByTestId('supplements-part');
  expect(screen.queryByTestId('supervision-line')).toBeNull();
});
