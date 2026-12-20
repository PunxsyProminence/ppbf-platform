/**
 * @jest-environment jsdom
 */

/*
 * The athlete's NUMBERS under a food day (NUTRI-2 N2-11a, lane S3a; docs/current/NUTRI2_PLAN.md 4.4). Pinned: five optional boxes in the units the route stores, a blank box
 * not sent and read "Not reported", typed values sent as typed (a non-number goes to the server as it is so ITS words say so), a first row for TODAY only, a Fix saving a NEW
 * row through corrects_amount_id in place, a coach-written row's "Corrected by your coach", a row that does not say who wrote it refused, a 409 re-pointing at the newest row
 * with the typing kept, a saved-but-unreadable answer saying Saved, one request per double tap, and nothing added up, compared or targeted.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { gymDayIso } from '@/src/lib/gymTime';
import { NOT_REPORTED, NUMBER_BOX_LABELS, NUMBERS_HEADING, SAVE_LABEL } from '@/src/shared/nutritionLogLines';

import AthleteIntakeNumbers from './AthleteIntakeNumbers';
import type { OwnPlanRead } from './useOwnNutritionPlan';

const TODAY = gymDayIso(new Date()) as string;
type Row = Record<string, unknown>;
const row = (id: string, loggedOn: string, over: Row = {}): Row => ({
  amount_id: id, logged_on: loggedOn, energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null,
  supersedes_amount_id: null, written_by: 'athlete', written_at: `${loggedOn}T15:00:00.000Z`, ...over,
});
const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});
function routes(days: Row[], onPost: (body: Record<string, unknown>) => Response | Promise<Response> = () => respond(500, {})) {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? onPost(JSON.parse(String(init.body))) : respond(200, { days, more: false })));
}
async function ready(ui: React.ReactElement) {
  const view = render(ui);
  await screen.findByTestId('intake-numbers');
  return view;
}
const box = (key: keyof typeof NUMBER_BOX_LABELS) => screen.getByLabelText(NUMBER_BOX_LABELS[key]) as HTMLInputElement;
const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);
const save = () => screen.getByRole('button', { name: SAVE_LABEL });

test('the units are the units the route stores: kcal, g, g, g, ml', () => {
  expect(Object.values(NUMBER_BOX_LABELS)).toEqual(['Energy (kcal)', 'Protein (g)', 'Carbohydrate (g)', 'Fat (g)', 'Fluid (ml)']);
});

test('today with no numbers: the heading and five empty boxes in order with Save; nothing defaulted', async () => {
  routes([]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(screen.getByText(NUMBERS_HEADING)).toBeTruthy();
  expect([...screen.getByTestId('intake-numbers').querySelectorAll('label')].map((label) => label.textContent)).toEqual(Object.values(NUMBER_BOX_LABELS));
  for (const key of Object.keys(NUMBER_BOX_LABELS) as Array<keyof typeof NUMBER_BOX_LABELS>) expect(box(key).value).toBe('');
  expect(save()).toBeTruthy();
});

test('Save sends only the boxes with a value, as numbers, no correction id, with the cookie; the saved numbers show "Not reported" for the rest, Saved. and Fix', async () => {
  routes([], () => respond(200, { day: row('a-1', TODAY, { energy_kcal: 2400, protein_g: 150.5 }) }));
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('energy_kcal'), { target: { value: ' 2400 ' } });
  fireEvent.change(box('protein_g'), { target: { value: '150.5' } });
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(screen.getByTestId('saved-numbers')).toBeTruthy());
  expect(posts()[0]).toEqual({ energy_kcal: 2400, protein_g: 150.5 });
  expect(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')?.[1]).toMatchObject({ credentials: 'include' });
  expect(screen.getByText(`${NUMBER_BOX_LABELS.energy_kcal}: 2400`)).toBeTruthy();
  expect(screen.getByText(`${NUMBER_BOX_LABELS.protein_g}: 150.5`)).toBeTruthy();
  expect(screen.getByText(`${NUMBER_BOX_LABELS.fat_g}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(screen.getByText('Saved.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Fix' })).toBeTruthy();
});

test('a value that is not a number goes to the server as typed, the SERVER\'s words show, and the typing stays', async () => {
  routes([], () => respond(400, { error: 'fat_g must be a number.' }));
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('fat_g'), { target: { value: '12,5' } });
  await act(async () => { fireEvent.click(save()); });
  expect((await screen.findByRole('alert')).textContent).toBe('fat_g must be a number.');
  expect(posts()[0]).toEqual({ fat_g: '12,5' });
  expect(box('fat_g').value).toBe('12,5');
});

test('".5" and "5." are numbers (one parse for every number box): they go as numbers, never answered with "not a number"; "1,5" still goes as typed text', async () => {
  routes([], () => respond(200, { day: row('a-1', TODAY, { protein_g: 0.5, fat_g: 5 }) }));
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '.5' } });
  fireEvent.change(box('fat_g'), { target: { value: '5.' } });
  fireEvent.change(box('fluid_ml'), { target: { value: '1,5' } });
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(posts()).toHaveLength(1));
  expect(posts()[0]).toEqual({ protein_g: 0.5, fat_g: 5, fluid_ml: '1,5' });
});

test('Fix opens the form with what was saved, sends the WHOLE day (a blank box is cleared) with corrects_amount_id, and the new row replaces the shown one', async () => {
  routes([row('a-1', TODAY, { energy_kcal: 2400, fluid_ml: 3000 })], () => respond(200, { day: row('a-2', TODAY, { energy_kcal: 2500, supersedes_amount_id: 'a-1' }) }));
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  expect(box('energy_kcal').value).toBe('2400');
  fireEvent.change(box('energy_kcal'), { target: { value: '2500' } });
  fireEvent.change(box('fluid_ml'), { target: { value: '' } });
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(screen.getByText(`${NUMBER_BOX_LABELS.energy_kcal}: 2500`)).toBeTruthy());
  expect(posts()[0]).toEqual({ energy_kcal: 2500, corrects_amount_id: 'a-1' });
  expect(screen.getByText(`${NUMBER_BOX_LABELS.fluid_ml}: ${NOT_REPORTED}`)).toBeTruthy();
});

test('an EARLIER day: with no numbers it says "Not reported" and offers no form (a first row is for today only); with numbers it shows them and can be fixed', async () => {
  routes([row('e-1', '2026-11-02', { energy_kcal: 1800 })]);
  const view = await ready(<AthleteIntakeNumbers loggedOn="2026-11-01" isToday={false} />);
  expect(screen.getByText(NOT_REPORTED)).toBeTruthy();
  expect(screen.queryByRole('button', { name: SAVE_LABEL })).toBeNull();
  view.unmount();
  await ready(<AthleteIntakeNumbers loggedOn="2026-11-02" isToday={false} />);
  expect(screen.getByText(`${NUMBER_BOX_LABELS.energy_kcal}: 1800`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  expect(box('energy_kcal').value).toBe('1800');
});

test('a row a COACH wrote says "Corrected by your coach on <date>"', async () => {
  routes([row('c-1', TODAY, { energy_kcal: 2000, written_by: 'staff' })]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(screen.getByTestId('corrected-by-coach').textContent).toMatch(/^Corrected by your coach on \S+/);
});

test('a row a COACH wrote carries "See what you wrote": it opens the athlete\'s own earlier numbers under "What you wrote" and hides again; a coach row with none, and a row the athlete wrote, show no button', async () => {
  routes([
    row('c-1', TODAY, { energy_kcal: 2600, protein_g: 160, written_by: 'staff', athlete_version: { amount_id: 'a-0', energy_kcal: 2500, protein_g: 155, carbohydrate_g: null, fat_g: null, fluid_ml: 3500, written_at: `${TODAY}T10:00:00.000Z` } }),
    row('c-2', '2026-01-01', { energy_kcal: 1900, written_by: 'staff', athlete_version: null }),
    row('a-1', '2026-01-02', { energy_kcal: 1800, athlete_version: { amount_id: 'x', energy_kcal: 1, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null, written_at: '2026-01-02T10:00:00.000Z' } }),
  ]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(screen.queryByTestId('what-you-wrote-numbers')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what you wrote' }));
  const own = within(screen.getByTestId('what-you-wrote-numbers'));
  expect(own.getByText('What you wrote')).toBeTruthy();
  expect(own.getByText(`${NUMBER_BOX_LABELS.energy_kcal}: 2500`)).toBeTruthy();
  expect(own.getByText(`${NUMBER_BOX_LABELS.protein_g}: 155`)).toBeTruthy();
  expect(own.getByText(`${NUMBER_BOX_LABELS.carbohydrate_g}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(own.getByText(`${NUMBER_BOX_LABELS.fluid_ml}: 3500`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide what you wrote' }));
  expect(screen.queryByTestId('what-you-wrote-numbers')).toBeNull();
});

test('an athlete-written row on the SHOWN day carries no button even when the server sends a version, and an empty {} version fails the read', async () => {
  const version = { amount_id: 'x', energy_kcal: 1, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null, written_at: `${TODAY}T10:00:00.000Z` };
  routes([row('a-1', TODAY, { energy_kcal: 1800, athlete_version: version })]);
  const view = await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(screen.getByTestId('saved-numbers')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'See what you wrote' })).toBeNull();
  view.unmount();
  fetchMock.mockImplementation(async () => respond(200, { days: [row('c-1', TODAY, { written_by: 'staff', athlete_version: {} })], more: false }));
  render(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(await screen.findByText('Couldn\'t load your numbers.')).toBeTruthy();
});

test('an older server (no athlete_version key) and a null both read as before, with no button; a version that is not the five numbers fails the read', async () => {
  routes([row('c-1', TODAY, { energy_kcal: 2600, written_by: 'staff' })]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(screen.queryByRole('button', { name: 'See what you wrote' })).toBeNull();
  expect(screen.getByTestId('corrected-by-coach')).toBeTruthy();
  fetchMock.mockImplementation(async () => respond(200, { days: [row('c-1', TODAY, { written_by: 'staff', athlete_version: { energy_kcal: 'lots' } })], more: false }));
  render(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(await screen.findByText('Couldn\'t load your numbers.')).toBeTruthy();
});

test('a row that does not say who wrote it, or has a value that is not a number, fails the read: no form that could save over unseen numbers; Try again loads it', async () => {
  fetchMock.mockImplementation(async () => respond(200, { days: [{ amount_id: 'x', logged_on: TODAY, energy_kcal: 100 }], more: false }));
  render(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(await screen.findByText('Couldn\'t load your numbers.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  routes([row('a-1', TODAY, { energy_kcal: 100 })]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again: Numbers (optional)' })); });
  expect(await screen.findByText(`${NUMBER_BOX_LABELS.energy_kcal}: 100`)).toBeTruthy();
});

test('409 on a FIRST row (started on another device): the server\'s words and the typing stay, and the next Save corrects the row that is there now', async () => {
  let current: Row[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.corrects_amount_id === undefined) {
        current = [row('other', TODAY, { energy_kcal: 1000 })];
        return respond(409, { error: 'This day already has numbers. Correct them instead.' });
      }
      return respond(200, { day: row('a-2', TODAY, { energy_kcal: 1000, protein_g: 90, supersedes_amount_id: 'other' }) });
    }
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '90' } });
  await act(async () => { fireEvent.click(save()); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/already has numbers/);
  await waitFor(() => expect(box('protein_g').value).toBe('90'));
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]).toEqual({ protein_g: 90, corrects_amount_id: 'other' });
});

test('a first-row form that was started before numbers arrived (a coach or another device, found by a plain re-read) keeps posting a FIRST row: no corrects_amount_id, so nothing is silently overwritten', async () => {
  let current: Row[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(409, { error: 'This day already has numbers. Correct them instead.' });
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '90' } });
  current = [row('other', TODAY, { energy_kcal: 1000 })];
  // A return event brings the row in WITHOUT any refused save.
  const realNow = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(realNow + 10_000);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  clock.mockRestore();
  await act(async () => { await Promise.resolve(); });
  expect(box('protein_g').value).toBe('90');
  await act(async () => { fireEvent.click(save()); });
  expect(posts()).toHaveLength(1);
  expect(posts()[0]).toEqual({ protein_g: 90 });
  expect((await screen.findByRole('alert')).textContent).toMatch(/already has numbers/);
});

test('after a 409 the WINNING numbers are shown ("Saved now:") with their writer line and the typing kept, and Save says it replaces them; the winner is on screen before the second Save', async () => {
  let current: Row[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.corrects_amount_id === undefined) {
        current = [row('coach-row', TODAY, { energy_kcal: 2400, fluid_ml: 3000, written_by: 'staff' })];
        return respond(409, { error: 'This day already has numbers. Correct them instead.' });
      }
      return respond(200, { day: row('a-2', TODAY, { protein_g: 90, supersedes_amount_id: 'coach-row' }) });
    }
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '90' } });
  await act(async () => { fireEvent.click(save()); });
  const shown = await screen.findByTestId('winning-numbers');
  // A live region, so a screen reader announces the winner Save is held for (lane A).
  // An ALWAYS-MOUNTED live region holds the winner (it is there before the 409 and the winner is filled into it).
  const region = screen.getByTestId('winning-numbers-region');
  expect(region.getAttribute('role')).toBe('status');
  expect(region.contains(shown)).toBe(true);
  const winning = within(shown);
  expect(winning.getByText('Saved now:')).toBeTruthy();
  expect(winning.getByText(`${NUMBER_BOX_LABELS.energy_kcal}: 2400`)).toBeTruthy();
  expect(winning.getByText(`${NUMBER_BOX_LABELS.fluid_ml}: 3000`)).toBeTruthy();
  expect(winning.getByTestId('corrected-by-coach')).toBeTruthy();
  expect(winning.getByText('Save will replace these with what you typed here.')).toBeTruthy();
  expect(box('protein_g').value).toBe('90');
  expect(posts()).toHaveLength(1);
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]).toEqual({ protein_g: 90, corrects_amount_id: 'coach-row' });
  await waitFor(() => expect(screen.queryByTestId('winning-numbers')).toBeNull());
});

test('Save waits for the winner: after a 409 it is OFF until the re-read has landed and the winner is shown; a re-read that FAILS does not hold Save forever', async () => {
  let release: (value: Response) => void = () => undefined;
  let gets = 0;
  fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Promise.resolve(respond(409, { error: 'This day already has numbers. Correct them instead.' }));
    gets += 1;
    if (gets === 1) return Promise.resolve(respond(200, { days: [], more: false }));
    if (gets === 2) return new Promise<Response>((resolve) => { release = resolve; });
    return Promise.resolve(respond(500, {}));
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '90' } });
  await act(async () => { fireEvent.click(save()); });
  await screen.findByRole('alert');
  expect((save() as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { release(respond(200, { days: [row('w', TODAY, { energy_kcal: 1000 })], more: false })); });
  expect(await screen.findByTestId('winning-numbers')).toBeTruthy();
  expect((save() as HTMLButtonElement).disabled).toBe(false);
});

test('a re-read after a 409 that FAILS leaves Save usable (the 409 words stay)', async () => {
  let gets = 0;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(409, { error: 'This day already has numbers. Correct them instead.' });
    gets += 1;
    return gets === 1 ? respond(200, { days: [], more: false }) : respond(500, {});
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('protein_g'), { target: { value: '90' } });
  await act(async () => { fireEvent.click(save()); });
  await screen.findByRole('alert');
  await waitFor(() => expect((save() as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByTestId('winning-numbers')).toBeNull();
});

test('409 on a FIX of a row since replaced: the next Save corrects the NEWEST row with the typing kept', async () => {
  let current: Row[] = [row('a-1', TODAY, { energy_kcal: 2000 })];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.corrects_amount_id === 'a-1') {
        current = [row('a-2', TODAY, { energy_kcal: 2100, supersedes_amount_id: 'a-1' })];
        return respond(409, { error: 'These numbers were already corrected. Reload and correct the newest.' });
      }
      return respond(200, { day: row('a-3', TODAY, { energy_kcal: 2200, supersedes_amount_id: 'a-2' }) });
    }
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
  fireEvent.change(box('energy_kcal'), { target: { value: '2200' } });
  await act(async () => { fireEvent.click(save()); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/already corrected/);
  await act(async () => { await Promise.resolve(); });
  expect(box('energy_kcal').value).toBe('2200');
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(posts()).toHaveLength(2));
  expect(posts()[1]).toEqual({ energy_kcal: 2200, corrects_amount_id: 'a-2' });
});

test('a save the server accepted but whose answer cannot be read says Saved and reads again, never "Couldn\'t save"', async () => {
  let gets = 0;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(200, { day: { amount_id: 'a-1' } });
    gets += 1;
    return respond(200, { days: gets === 1 ? [] : [row('a-1', TODAY, { energy_kcal: 700 })], more: false });
  });
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('energy_kcal'), { target: { value: '700' } });
  await act(async () => { fireEvent.click(save()); });
  expect(await screen.findByText(`${NUMBER_BOX_LABELS.energy_kcal}: 700`)).toBeTruthy();
  expect(screen.queryByText('Couldn\'t save. Try again.')).toBeNull();
});

test('two taps on Save in one moment send ONE request', async () => {
  routes([], () => respond(200, { day: row('a-1', TODAY, { energy_kcal: 1 }) }));
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  fireEvent.change(box('energy_kcal'), { target: { value: '1' } });
  const button = save();
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(posts()).toHaveLength(1);
});

test('it adds nothing: no total, target, band, score, ready or warning word beside the numbers', async () => {
  routes([row('a-1', TODAY, { energy_kcal: 2400, protein_g: 150, carbohydrate_g: 300, fat_g: 70, fluid_ml: 3000 })]);
  const view = await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday />);
  expect(view.container.textContent).not.toMatch(/total|target|goal|band|score|ready|warning|limit|inside|outside|low|high|good|%/i);
});

// ---- Step 5: the coach's target beside each box (NUTRI-2 N2-11a) ----

const PLAN = (targets: Record<string, { value_min: number | null; value_max: number | null } | null> = {}): OwnPlanRead => ({
  state: 'ready',
  plan: {
    targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null, ...targets },
    supervision: null,
  },
});
const FAILED: OwnPlanRead = { state: 'failed' };
const LOADING: OwnPlanRead = { state: 'loading' };

test('step 5: under each box the coach\'s target, exactly as stored and in its own units, today only: decimals stay decimals, one end reads at least / up to, none set shows nothing', async () => {
  routes([]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday ownPlan={PLAN({
    energy_kcal_day: { value_min: 2200, value_max: 2600 },
    protein_g_kg_day: { value_min: 1.6, value_max: 2.2 },
    fluid_ml_day: { value_min: 3000, value_max: null },
  })} />);
  expect(screen.getByTestId('target-energy_kcal').textContent).toBe('Your coach\'s target: 2200–2600 kcal a day');
  expect(screen.getByTestId('target-protein_g').textContent).toBe('Your coach\'s target: 1.6–2.2 g/kg a day');
  expect(screen.getByTestId('target-fluid_ml').textContent).toBe('Your coach\'s target: at least 3000 ml a day');
  expect(screen.queryByTestId('target-carbohydrate_g')).toBeNull();
  expect(screen.queryByTestId('target-fat_g')).toBeNull();
  // Each target line is tied to its box for a screen reader (#2903 nit); a box with no target has no description.
  const describedBy = box('protein_g').getAttribute('aria-describedby');
  expect(describedBy).not.toBeNull();
  expect(document.getElementById(describedBy as string)).toBe(screen.getByTestId('target-protein_g'));
  expect(box('fat_g').getAttribute('aria-describedby')).toBeNull();
});

test('step 5: the target also shows beside the SAVED numbers, and typing a number never changes or compares with it', async () => {
  routes([row('a-1', TODAY, { protein_g: 150 })]);
  await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday ownPlan={PLAN({ protein_g_kg_day: { value_min: 1.6, value_max: 2.2 } })} />);
  expect(screen.getByTestId('target-protein_g').textContent).toBe('Your coach\'s target: 1.6–2.2 g/kg a day');
  expect(screen.getByText(`${NUMBER_BOX_LABELS.protein_g}: 150`)).toBeTruthy();
  const view = screen.getByTestId('intake-numbers');
  expect(view.textContent).not.toMatch(/above|below|under|over|on track|met|reached|inside|outside/i);
});

test('step 5: an EARLIER day shows no targets (the target in force today is not the target of that day)', async () => {
  routes([row('e-1', '2026-11-02', { energy_kcal: 1800 })]);
  await ready(<AthleteIntakeNumbers loggedOn="2026-11-02" isToday={false} ownPlan={PLAN({ energy_kcal_day: { value_min: 2200, value_max: 2600 } })} />);
  expect(screen.queryByTestId('target-energy_kcal')).toBeNull();
  expect(screen.queryByText(/Your coach's target/)).toBeNull();
});

test('step 5: when the plan read FAILED, today says so in words (never silence); while it loads, or for an earlier day, nothing', async () => {
  routes([]);
  const failed = await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday ownPlan={FAILED} />);
  expect(screen.getByTestId('targets-unavailable').textContent).toBe('Targets aren\'t available right now.');
  failed.unmount();
  const loading = await ready(<AthleteIntakeNumbers loggedOn={TODAY} isToday ownPlan={LOADING} />);
  expect(screen.queryByTestId('targets-unavailable')).toBeNull();
  loading.unmount();
  await ready(<AthleteIntakeNumbers loggedOn="2026-11-02" isToday={false} ownPlan={FAILED} />);
  expect(screen.queryByTestId('targets-unavailable')).toBeNull();
});
