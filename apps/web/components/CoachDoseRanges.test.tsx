/**
 * @jest-environment jsdom
 */

/*
 * The coach's "Dose ranges" section for the selected athlete (NUTRI-2 N2-11a, lane S4c; docs/current/NUTRI2_PLAN.md 2.5). Pinned: the ranges in force as stored with who set them and why; the supplement chosen ONLY from the
 * Long Road list (no free text; the setter is hidden when the list cannot be read); the Long Road row's own dosing shown beside the form as the adult reference for every athlete, the Australian Institute of Sport lines
 * for caffeine only; a BLANK form (nothing suggested or prefilled from the Long Road); the numbers as typed (a plain decimal as a number, anything else as the text so the server's words say so); a clear only through
 * "Clear range" with a reason; the server's own refusal words with the typing kept; the re-read before every save (a changed range: nothing sent, "Changed by ...", one explicit Save after it).
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { DOSE_RANGE_NO_ACCESS, DOSE_RANGE_READ_FAILED, doseRangeAisAdultLine, doseRangeAisYouthLine } from '@/src/shared/coachDoseRangeLines';
import { nutritionValue } from '@/src/shared/nutritionRecoverySources';

import CoachDoseRanges from './CoachDoseRanges';

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const UNITS = ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'];
const PERS = ['dose', 'day'];
const CHART = { supplement_table: { available: true, rows: [
  { supplement: 'Creatine monohydrate', dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' },
  { supplement: 'Caffeine', dosing: '3–6 mg/kg, 45–60 min pre-competition' },
  { supplement: 'Everything else (most vitamins and herbs)', dosing: '—' },
] } };
const row = (id: string, pick: string, low: number | null, high: number | null, over: Record<string, unknown> = {}) => ({
  range_id: id, athlete_id: 'ath-1', long_road_pick: pick, range_low: low, range_high: high, unit: low === null ? null : 'g', per: low === null ? null : 'day', reason: 'Coach plan',
  set_by_account_id: 'a', set_by_role: 'coach', set_at: '2026-11-02T15:00:00.000Z', set_by_name: 'Coach Dana', ...over,
});
const reading = (ranges: unknown[] = [], history: unknown[] = ranges) => ({ ok: true, units: UNITS, pers: PERS, ranges, history });

let current: unknown;
let chartBody: unknown;
const posts: Array<Record<string, unknown>> = [];
function serve(initial: unknown, onPost: (body: Record<string, unknown>) => Response = () => respond(200, { ok: true })) {
  current = initial;
  chartBody = CHART;
  posts.length = 0;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/nutrition-information')) return chartBody === null ? respond(500, {}) : respond(200, chartBody);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return onPost(body);
    }
    return respond(200, current);
  });
}
async function show() {
  const view = render(<CoachDoseRanges athleteId="ath-1" athleteName="Sam" />);
  await screen.findByRole('heading', { name: 'Dose ranges: Sam' });
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/nutrition-information'))).toBe(true));
  return view;
}
const openSet = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Set a dose range' }));
  return within(screen.getByTestId('coach-dose-range-form'));
};
const fill = (form: ReturnType<typeof within>, over: { pick?: string; low?: string; high?: string; unit?: string; per?: string; reason?: string }) => {
  if (over.pick !== undefined) fireEvent.change(form.getByLabelText('Supplement (Long Road list)'), { target: { value: over.pick } });
  if (over.low !== undefined) fireEvent.change(form.getByLabelText('Lowest dose'), { target: { value: over.low } });
  if (over.high !== undefined) fireEvent.change(form.getByLabelText('Highest dose'), { target: { value: over.high } });
  if (over.unit !== undefined) fireEvent.change(form.getByLabelText('Unit'), { target: { value: over.unit } });
  if (over.per !== undefined) fireEvent.change(form.getByLabelText('Per'), { target: { value: over.per } });
  if (over.reason !== undefined) fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: over.reason } });
};
const saveButton = (form: ReturnType<typeof within>) => form.getByRole('button', { name: /^(Save range|Clear this range)$/ }) as HTMLButtonElement;

test('reads the route by athlete id with the cookie; the ranges in force show as stored with who set them and why; none reads "No dose range set"', async () => {
  serve(reading([row('r-1', 'Creatine monohydrate', 3, 5.5), row('r-2', 'Caffeine', 100, 200, { unit: 'mg', per: 'dose', reason: 'Light athlete' })]));
  await show();
  expect(String(fetchMock.mock.calls[0][0])).toContain('/api/pilot/coach/athlete-dose-ranges?athlete_id=ath-1');
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include' });
  const rows = screen.getAllByTestId('coach-dose-range-row');
  expect(within(rows[0]).getByText('3–5.5 g a day')).toBeTruthy();
  expect(within(rows[0]).getByText(/^Set by Coach Dana on /)).toBeTruthy();
  expect(within(rows[1]).getByText('100–200 mg per dose')).toBeTruthy();
  expect(within(rows[1]).getByText('Reason: Light athlete')).toBeTruthy();
});

test('nothing set reads "No dose range set"', async () => {
  serve(reading());
  await show();
  expect(screen.getByText('No dose range set')).toBeTruthy();
});

test('the supplement is chosen ONLY from the Long Road rows that have a dose (no free text); the form opens BLANK; the Long Road dosing shows beside it as the adult reference for every athlete, with the AIS lines for caffeine only', async () => {
  serve(reading());
  await show();
  const form = await openSet();
  const select = form.getByLabelText('Supplement (Long Road list)') as HTMLSelectElement;
  expect(select.tagName).toBe('SELECT');
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Choose a supplement', 'Creatine monohydrate', 'Caffeine']);
  for (const label of ['Lowest dose', 'Highest dose']) expect((form.getByLabelText(label) as HTMLInputElement).value).toBe('');
  expect((form.getByLabelText('Unit') as HTMLSelectElement).value).toBe('');
  expect((form.getByLabelText('Per') as HTMLSelectElement).value).toBe('');
  expect(screen.queryByTestId('coach-dose-range-reference')).toBeNull();
  fill(form, { pick: 'Creatine monohydrate' });
  const reference = within(screen.getByTestId('coach-dose-range-reference'));
  expect(reference.getByText('Long Road dose (adult reference). Source: LR-160')).toBeTruthy();
  expect(reference.getByText('3–5 g/day continuously; optional 20 g/day loading × 5–7 days')).toBeTruthy();
  expect(reference.queryByText(/Australian Institute of Sport/)).toBeNull();
  fill(form, { pick: 'Caffeine' });
  expect(within(screen.getByTestId('coach-dose-range-reference')).getAllByText(/^Australian Institute of Sport/)).toHaveLength(2);
  expect(screen.queryByText(/not advice|in range|inside|cap/i)).toBeNull();
});

test('the two AIS caffeine lines are built from the PINNED values (the same ones the athlete side uses), so the numbers cannot drift apart', () => {
  const adult = nutritionValue('CAFFEINE_ADULT_REF')?.value as { mgAtOneTimeAtMost: number; mgPerDayAllSourcesAtMost: number };
  const youth = nutritionValue('CAFFEINE_YOUTH_REF')?.value as { mgPerKgDayBelow: number };
  expect(doseRangeAisAdultLine()).toBe(`Australian Institute of Sport, adults: no more than ${adult.mgPerDayAllSourcesAtMost} mg a day from all sources and no more than ${adult.mgAtOneTimeAtMost} mg at any one time.`);
  expect(doseRangeAisYouthLine()).toBe(`Australian Institute of Sport, under 18s: advised to keep caffeine below ${youth.mgPerKgDayBelow} mg/kg a day.`);
  expect(`${doseRangeAisAdultLine()} ${doseRangeAisYouthLine()}`).toMatch(/400 mg.*200 mg.*2\.5 mg\/kg/);
});

test('Save needs a supplement, both ends, a unit, a per and a reason; it posts all fields with the numbers as typed, then reads again and says Saved at the section level', async () => {
  serve(reading(), () => {
    current = reading([row('r-new', 'Creatine monohydrate', 3, 5)]);
    return respond(200, { ok: true });
  });
  await show();
  const form = await openSet();
  expect(saveButton(form).disabled).toBe(true);
  fill(form, { pick: 'Creatine monohydrate', low: '3', high: '5', unit: 'g', per: 'day' });
  expect(saveButton(form).disabled).toBe(true);
  fill(form, { reason: ' Per the sports dietitian ' });
  expect(saveButton(form).disabled).toBe(false);
  await act(async () => { fireEvent.click(saveButton(form)); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ athlete_id: 'ath-1', long_road_pick: 'Creatine monohydrate', range_low: 3, range_high: 5, unit: 'g', per: 'day', reason: 'Per the sports dietitian' });
  expect((await screen.findByTestId('coach-dose-ranges-saved')).textContent).toBe('Saved.');
  expect(await screen.findByText('3–5 g a day')).toBeTruthy();
  expect(screen.queryByTestId('coach-dose-range-form')).toBeNull();
});

test('a number that is not a plain decimal goes to the server as typed, so ITS words answer it; ".5" goes as a number; the server\'s refusal shows verbatim with the typing kept', async () => {
  serve(reading(), () => respond(400, { error: 'range_low must be a number from 0 to 100000' }));
  await show();
  const form = await openSet();
  fill(form, { pick: 'Creatine monohydrate', low: '1,5', high: '.5', unit: 'g', per: 'day', reason: 'r' });
  await act(async () => { fireEvent.click(saveButton(form)); });
  expect(await screen.findByText('range_low must be a number from 0 to 100000')).toBeTruthy();
  expect(posts[0]).toMatchObject({ range_low: '1,5', range_high: 0.5 });
  expect((form.getByLabelText('Lowest dose') as HTMLInputElement).value).toBe('1,5');
  expect((form.getByLabelText('Reason (required)') as HTMLTextAreaElement).value).toBe('r');
});

test('the form is shown to everyone who can read; a non-coach gets the SERVER\'s own words (DOSE_RANGE_COACH_ONLY) and nothing is cleared', async () => {
  serve(reading([row('r-1', 'Caffeine', 100, 200)]), () => respond(403, { error: 'Only a coach can set a dose range.' }));
  await show();
  const form = await openSet();
  fill(form, { pick: 'Caffeine', low: '100', high: '150', unit: 'mg', per: 'dose', reason: 'x' });
  await act(async () => { fireEvent.click(saveButton(form)); });
  expect(await screen.findByText('Only a coach can set a dose range.')).toBeTruthy();
  expect((form.getByLabelText('Highest dose') as HTMLInputElement).value).toBe('150');
  expect(screen.getByText('100–200 g a day')).toBeTruthy();
});

test('picking a supplement that already has a range says so and that Save replaces it; the form stays blank', async () => {
  serve(reading([row('r-1', 'Creatine monohydrate', 3, 5)]));
  await show();
  const form = await openSet();
  expect(screen.queryByTestId('coach-dose-range-existing')).toBeNull();
  fill(form, { pick: 'Caffeine' });
  expect(screen.queryByTestId('coach-dose-range-existing')).toBeNull();
  fill(form, { pick: 'Creatine monohydrate' });
  expect(screen.getByTestId('coach-dose-range-existing').textContent).toBe('A range is already set for this supplement: 3–5 g a day. Save replaces it.');
  expect((form.getByLabelText('Lowest dose') as HTMLInputElement).value).toBe('');
});

test('the section-level "Saved." is cleared by the next interaction', async () => {
  serve(reading(), () => {
    current = reading([row('r-new', 'Creatine monohydrate', 3, 5)]);
    return respond(200, { ok: true });
  });
  await show();
  const form = await openSet();
  fill(form, { pick: 'Creatine monohydrate', low: '3', high: '5', unit: 'g', per: 'day', reason: 'r' });
  await act(async () => { fireEvent.click(saveButton(form)); });
  expect((await screen.findByTestId('coach-dose-ranges-saved')).textContent).toBe('Saved.');
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  expect(screen.queryByTestId('coach-dose-ranges-saved')).toBeNull();
});

test('a setter the server could not name (set_by_name null) reads "Set by a coach on <date>" in the list and the history, and "Changed by a coach" in the guard; a name of the wrong type refuses the read', async () => {
  serve(reading([row('r-1', 'Creatine monohydrate', 3, 5, { set_by_name: null })]));
  await show();
  expect(within(screen.getAllByTestId('coach-dose-range-row')[0]).getByText(/^Set by a coach on /)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  expect(within(screen.getByTestId('coach-dose-ranges-history')).getByText(/^Set by a coach on /)).toBeTruthy();
  expect(screen.queryByText(/Your coach/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change: Creatine monohydrate' }));
  const form = within(screen.getByTestId('coach-dose-range-form'));
  fill(form, { high: '6', reason: 'Mine' });
  current = reading([row('r-2', 'Creatine monohydrate', 4, 6, { set_by_name: null })]);
  await act(async () => { fireEvent.click(saveButton(form)); });
  expect((await screen.findByTestId('coach-dose-range-changed')).textContent).toMatch(/^Changed by a coach on .*: 4–6 g a day$/);
  expect(posts).toHaveLength(0);
});

test('a dose-range set_by_name of the wrong type refuses the read', async () => {
  serve(reading([row('r-1', 'Caffeine', 100, 200, { set_by_name: 7 })]));
  render(<CoachDoseRanges athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(DOSE_RANGE_READ_FAILED)).toBeTruthy();
});

test('Change opens the form filled from the STORED range (not from the Long Road) with the supplement fixed; Clear needs a reason and posts all four null', async () => {
  serve(reading([row('r-1', 'Creatine monohydrate', 3, 5)]));
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Change: Creatine monohydrate' }));
  let form = within(screen.getByTestId('coach-dose-range-form'));
  expect((form.getByLabelText('Lowest dose') as HTMLInputElement).value).toBe('3');
  expect((form.getByLabelText('Unit') as HTMLSelectElement).value).toBe('g');
  expect(form.queryByLabelText('Supplement (Long Road list)')).toBeNull();
  fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Clear range: Creatine monohydrate' }));
  form = within(screen.getByTestId('coach-dose-range-form'));
  expect(form.queryByLabelText('Lowest dose')).toBeNull();
  expect(saveButton(form).disabled).toBe(true);
  fill(form, { reason: 'Plan ended' });
  await act(async () => { fireEvent.click(saveButton(form)); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ athlete_id: 'ath-1', long_road_pick: 'Creatine monohydrate', range_low: null, range_high: null, unit: null, per: null, reason: 'Plan ended' });
});

test('when the Long Road list cannot be read the setter is HIDDEN (no free text) and says so; the ranges already set still show', async () => {
  serve(reading([row('r-1', 'Caffeine', 100, 200)]));
  chartBody = null;
  await show();
  expect(await screen.findByTestId('coach-dose-range-names-unavailable')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set a dose range' })).toBeNull();
  expect(screen.getByText('100–200 g a day')).toBeTruthy();
});

describe('the range in force for the supplement changed since the form was filled (App Overwatch 2026-12-19: re-read just before the POST)', () => {
  test('nothing is sent; "Changed by <name> on <date>: <value>" shows, the typing is kept, and one explicit Save after it goes through', async () => {
    serve(reading());
    await show();
    const form = await openSet();
    fill(form, { pick: 'Caffeine', low: '100', high: '150', unit: 'mg', per: 'dose', reason: 'Mine' });
    current = reading([row('r-other', 'Caffeine', 200, 300, { unit: 'mg', per: 'dose', set_by_name: 'Coach Lee' })]);
    await act(async () => { fireEvent.click(saveButton(form)); });
    const line = await screen.findByTestId('coach-dose-range-changed');
    expect(line.textContent).toMatch(/^Changed by Coach Lee on .*: 200–300 mg per dose$/);
    expect(posts).toHaveLength(0);
    expect((form.getByLabelText('Highest dose') as HTMLInputElement).value).toBe('150');
    expect((form.getByLabelText('Reason (required)') as HTMLTextAreaElement).value).toBe('Mine');
    await act(async () => { fireEvent.click(saveButton(form)); });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ long_road_pick: 'Caffeine', range_low: 100, range_high: 150 });
  });

  test('a range cleared meanwhile reads "Cleared"', async () => {
    serve(reading([row('r-1', 'Caffeine', 100, 200, { unit: 'mg', per: 'dose' })]));
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Change: Caffeine' }));
    const form = within(screen.getByTestId('coach-dose-range-form'));
    fill(form, { high: '180', reason: 'Mine' });
    current = reading([], [row('r-clear', 'Caffeine', null, null, { set_by_name: 'Coach Lee' }), row('r-1', 'Caffeine', 100, 200)]);
    await act(async () => { fireEvent.click(saveButton(form)); });
    expect((await screen.findByTestId('coach-dose-range-changed')).textContent).toMatch(/^Changed by Coach Lee on .*: Cleared$/);
    expect(posts).toHaveLength(0);
  });

  test('a re-read that fails sends nothing and says it could not save', async () => {
    serve(reading());
    await show();
    const form = await openSet();
    fill(form, { pick: 'Caffeine', low: '1', high: '2', unit: 'mg', per: 'dose', reason: 'r' });
    fetchMock.mockImplementation(async () => respond(500, {}));
    await act(async () => { fireEvent.click(saveButton(form)); });
    expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
    expect(posts).toHaveLength(0);
  });
});

test('History lists every row (set, changed and cleared) newest first with who and why', async () => {
  serve(reading([row('r-2', 'Caffeine', 100, 200)], [row('r-3', 'Creatine monohydrate', null, null, { reason: 'Stopped' }), row('r-2', 'Caffeine', 100, 200), row('r-1', 'Caffeine', 50, 100)]));
  await show();
  expect(screen.queryByTestId('coach-dose-ranges-history')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  const history = within(screen.getByTestId('coach-dose-ranges-history'));
  expect(history.getByText('Creatine monohydrate: Cleared')).toBeTruthy();
  expect(history.getByText('Caffeine: 50–100 g a day')).toBeTruthy();
  expect(history.getByText('Reason: Stopped')).toBeTruthy();
});

test('a 403 shows the siblings\' sentence and no form; a failed read is never "no dose range set" and offers Try again', async () => {
  fetchMock.mockImplementation(async (url: string) => (String(url).includes('/nutrition-information') ? respond(200, CHART) : respond(403, { error: 'no' })));
  const first = render(<CoachDoseRanges athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(DOSE_RANGE_NO_ACCESS)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set a dose range' })).toBeNull();
  first.unmount();
  let healthy = false;
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).includes('/nutrition-information')) return respond(200, CHART);
    return healthy ? respond(200, reading()) : respond(500, {});
  });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  render(<CoachDoseRanges athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(DOSE_RANGE_READ_FAILED)).toBeTruthy();
  expect(screen.queryByText('No dose range set')).toBeNull();
  healthy = true;
  fireEvent.click(screen.getByRole('button', { name: 'Try loading the dose ranges again' }));
  expect(await screen.findByText('No dose range set')).toBeTruthy();
});

test('two taps on Save in one moment send ONE request', async () => {
  let release: (value: Response) => void = () => undefined;
  serve(reading());
  const base = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => (init?.method === 'POST' ? new Promise<Response>((resolve) => { release = resolve; posts.push(JSON.parse(String(init.body))); }) : base(url, init)));
  await show();
  const form = await openSet();
  fill(form, { pick: 'Caffeine', low: '1', high: '2', unit: 'mg', per: 'dose', reason: 'r' });
  await act(async () => { fireEvent.click(saveButton(form)); });
  await waitFor(() => expect(posts).toHaveLength(1));
  await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Saving…' })); });
  expect(posts).toHaveLength(1);
  await act(async () => { release(respond(200, { ok: true })); });
});
