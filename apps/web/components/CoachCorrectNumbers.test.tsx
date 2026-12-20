/**
 * @jest-environment jsdom
 */

/*
 * The coach's CORRECT forms for the athlete's NUMBERS and DOSE AMOUNT (NUTRI-2 N2-11a, lane S4e). Pinned: each form opens FILLED from the stored row; the whole day is posted (an emptied box as null, a number as typed so the
 * server's words answer a bad one); the dose goes to the entry it is on with unit, per and split; the server's own refusal words with the typing kept; a re-read before every save (a row changed meanwhile: nothing sent,
 * "Changed by <the athlete | a coach> on <date>:" and what is there now, the typing kept, the form now corrects THAT row, one explicit Save after); a dose that moved with a corrected entry is followed to the entry it is on now;
 * a failed re-read sends nothing; Saved at the section level; one request per double tap; nothing is calculated, converted or compared.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachFoodAndSupplements from './CoachFoodAndSupplements';

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const amounts = (id: string, loggedOn: string, over: Record<string, unknown> = {}) => ({
  amount_id: id, logged_on: loggedOn, energy_kcal: 2400, protein_g: 150.5, carbohydrate_g: null, fat_g: 70, fluid_ml: 3000, written_by: 'athlete', written_at: `${loggedOn}T15:00:00.000Z`, ...over,
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({
  use_id: id, product: 'Creatine monohydrate', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: null, timing: null, note: null, long_road_pick: null,
  written_by: 'athlete', written_at: '2026-11-01T15:00:00.000Z', athlete_version: null, ...over,
});
const dose = (doseId: string, useId: string, over: Record<string, unknown> = {}) => ({
  dose_id: doseId, use_id: useId, amount: 4, unit: 'g', per: 'day', split: false, written_by: 'athlete', written_at: '2026-11-01T16:00:00.000Z',
  check: { status: 'inside', line: 'Inside the Long Road range. This compares numbers; it is not advice to take it.' }, ...over,
});

let numberDays: unknown[];
let entries: unknown[];
let doses: unknown[];
const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
let onPost: (url: string, body: Record<string, unknown>) => Response = () => respond(200, { ok: true });
function serve(initial: { numbers?: unknown[]; entries?: unknown[]; doses?: unknown[] }) {
  numberDays = initial.numbers ?? [];
  entries = initial.entries ?? [];
  doses = initial.doses ?? [];
  posts.length = 0;
  onPost = () => respond(200, { ok: true });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push({ url: u, body });
      return onPost(u, body);
    }
    if (u.includes('athlete-intake-logs')) return respond(200, { days: [], more: false });
    if (u.includes('athlete-intake-amounts')) return respond(200, { days: numberDays, more: false });
    if (u.includes('athlete-supplement-doses')) return respond(200, { doses, long_road: null, more: false });
    if (u.includes('athlete-supplements')) return respond(200, { entries, more: false });
    return respond(404, {});
  });
}
async function show() {
  const view = render(<CoachFoodAndSupplements athleteId="ath-1" athleteName="Sam" />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return view;
}
const numbersForm = () => within(screen.getByTestId('coach-correct-numbers-form'));
const doseForm = () => within(screen.getByTestId('coach-correct-dose-form'));
const saveCorrection = () => screen.getByRole('button', { name: 'Save correction' }) as HTMLButtonElement;
const openNumbers = () => fireEvent.click(screen.getByRole('button', { name: /^Correct: Numbers / }));
const openDose = () => fireEvent.click(screen.getByRole('button', { name: /^Correct: Dose amount / }));

test('numbers: Correct opens the form FILLED from the stored day (an empty box stays empty), says empty boxes are cleared, and Cancel closes it', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  await show();
  openNumbers();
  const form = numbersForm();
  expect((form.getByLabelText('Energy (kcal)') as HTMLInputElement).value).toBe('2400');
  expect((form.getByLabelText('Protein (g)') as HTMLInputElement).value).toBe('150.5');
  expect((form.getByLabelText('Carbohydrate (g)') as HTMLInputElement).value).toBe('');
  expect(form.getByText('Boxes left empty are cleared.')).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByTestId('coach-correct-numbers-form')).toBeNull();
  expect(posts).toHaveLength(0);
});

test('numbers: Save correction posts the WHOLE day to the coach route naming the row (an emptied box as null; ".5" as a number), converts nothing, then reads again and says Saved at the section level', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  onPost = () => {
    numberDays = [amounts('a2', '2026-11-03', { energy_kcal: 2600, written_by: 'staff' })];
    return respond(200, { day: {} });
  };
  await show();
  openNumbers();
  const form = numbersForm();
  fireEvent.change(form.getByLabelText('Energy (kcal)'), { target: { value: '2600' } });
  fireEvent.change(form.getByLabelText('Protein (g)'), { target: { value: '' } });
  fireEvent.change(form.getByLabelText('Carbohydrate (g)'), { target: { value: '.5' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].url).toContain('/api/pilot/coach/athlete-intake-amounts');
  expect(posts[0].body).toEqual({ athlete_id: 'ath-1', corrects_amount_id: 'a1', energy_kcal: 2600, protein_g: null, carbohydrate_g: 0.5, fat_g: 70, fluid_ml: 3000 });
  expect((await screen.findByTestId('coach-food-saved')).textContent).toBe('Saved.');
  expect(await screen.findByTestId('corrected-by-a-coach')).toBeTruthy();
});

test('numbers: a value that is not a plain decimal goes as typed so the SERVER\'s words answer it, and they show verbatim with the typing kept', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  onPost = () => respond(400, { error: 'energy_kcal must be a whole number.' });
  await show();
  openNumbers();
  fireEvent.change(numbersForm().getByLabelText('Energy (kcal)'), { target: { value: '2,400' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('energy_kcal must be a whole number.')).toBeTruthy();
  expect(posts[0].body.energy_kcal).toBe('2,400');
  expect((numbersForm().getByLabelText('Energy (kcal)') as HTMLInputElement).value).toBe('2,400');
});

test('numbers: a day changed meanwhile sends nothing, shows "Changed by the athlete on <date>:" and the numbers now there, keeps the typing, and one explicit Save corrects THAT row', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  await show();
  openNumbers();
  fireEvent.change(numbersForm().getByLabelText('Fat (g)'), { target: { value: '65' } });
  numberDays = [amounts('a9', '2026-11-03', { energy_kcal: 2500, fat_g: null })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText(/^Changed by the athlete on .*:$/)).toBeTruthy();
  expect(changed.getByText('Energy (kcal): 2500')).toBeTruthy();
  expect(changed.getByText('Fat (g): Not reported')).toBeTruthy();
  expect(posts).toHaveLength(0);
  expect((numbersForm().getByLabelText('Fat (g)') as HTMLInputElement).value).toBe('65');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ corrects_amount_id: 'a9', fat_g: 65, energy_kcal: 2400 });
});

test('numbers and dose changed meanwhile by a coach the server NAMED read "Changed by <name> on <date>:"; with no name, "a coach"', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')], entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openNumbers();
  numberDays = [amounts('a9', '2026-11-03', { written_by: 'staff', written_by_name: 'Coach Jordan Rivera' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/^Changed by Coach Jordan Rivera on .*:$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  openDose();
  doses = [dose('d9', 'u1', { written_by: 'staff', written_by_name: null })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/^Changed by a coach on .*:$/)).toBeTruthy();
});

test('numbers: a re-read that FAILS sends nothing and says it could not save', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  await show();
  openNumbers();
  fetchMock.mockImplementation(async () => respond(500, {}));
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('dose: Correct opens the form FILLED (amount, unit, per, split) and Save needs an amount', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1', { amount: 3.5, unit: 'mg_per_kg', per: 'dose', split: true })] });
  await show();
  openDose();
  const form = doseForm();
  expect((form.getByLabelText('Amount') as HTMLInputElement).value).toBe('3.5');
  expect((form.getByLabelText('Unit') as HTMLSelectElement).value).toBe('mg_per_kg');
  expect((form.getByLabelText('Per') as HTMLSelectElement).value).toBe('dose');
  expect((form.getByLabelText('Split dose') as HTMLInputElement).checked).toBe(true);
  fireEvent.change(form.getByLabelText('Amount'), { target: { value: '' } });
  expect(saveCorrection().disabled).toBe(true);
  expect(form.getByRole('button', { name: 'Cancel' })).toBeTruthy();
});

test('dose: Save correction posts the amount as a number with its unit, per and split to the entry; the server\'s refusal shows verbatim; a text amount goes as typed', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  fireEvent.change(doseForm().getByLabelText('Amount'), { target: { value: '5' } });
  fireEvent.change(doseForm().getByLabelText('Unit'), { target: { value: 'mg' } });
  fireEvent.click(doseForm().getByLabelText('Split dose'));
  onPost = () => {
    doses = [dose('d2', 'u1', { amount: 5, unit: 'mg', split: true, written_by: 'staff' })];
    return respond(200, { dose: {} });
  };
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].url).toContain('/api/pilot/coach/athlete-supplement-doses');
  expect(posts[0].body).toEqual({ athlete_id: 'ath-1', use_id: 'u1', amount: 5, unit: 'mg', per: 'day', split: true });
  expect((await screen.findByTestId('coach-food-saved')).textContent).toBe('Saved.');
  expect(await screen.findByTestId('dose-corrected-by-a-coach')).toBeTruthy();
  // A refusal, with a text amount.
  openDose();
  onPost = () => respond(400, { error: 'amount must be a number.' });
  fireEvent.change(doseForm().getByLabelText('Amount'), { target: { value: '1,5' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('amount must be a number.')).toBeTruthy();
  expect(posts[1].body.amount).toBe('1,5');
  expect((doseForm().getByLabelText('Amount') as HTMLInputElement).value).toBe('1,5');
});

test('dose: a dose changed meanwhile sends nothing, shows "Changed by a coach on <date>:" and the dose now in force, keeps the typing, and the next Save goes through', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  fireEvent.change(doseForm().getByLabelText('Amount'), { target: { value: '5' } });
  doses = [dose('d9', 'u1', { amount: 6, written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText(/^Changed by a coach on .*:$/)).toBeTruthy();
  expect(changed.getByText('Dose amount: 6 g per day')).toBeTruthy();
  expect(posts).toHaveLength(0);
  expect((doseForm().getByLabelText('Amount') as HTMLInputElement).value).toBe('5');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ use_id: 'u1', amount: 5 });
});

test('dose: when the ENTRY was corrected meanwhile the dose moved to the new entry id: the same dose still stands, so it saves to the entry it is on now', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  doses = [dose('d1', 'u2')];
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ use_id: 'u2' });
});

test('dose: a dose that cannot be found any more sends nothing and says what to do; a failed re-read sends nothing', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  doses = [];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/changed again while you were editing/)).toBeTruthy();
  fetchMock.mockImplementation(async () => respond(500, {}));
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('dose: when the ENTRY and its DOSE were both replaced meanwhile, the dose now in force on the entry that replaced it is shown, nothing is sent, and the next Save goes to that entry', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  fireEvent.change(doseForm().getByLabelText('Amount'), { target: { value: '5' } });
  entries = [entry('u2', { supersedes_use_id: 'u1' })];
  doses = [dose('d9', 'u2', { amount: 6, written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText(/^Changed by a coach on .*:$/)).toBeTruthy();
  expect(changed.getByText('Dose amount: 6 g per day')).toBeTruthy();
  expect(screen.queryByText(/changed again while you were editing/)).toBeNull();
  expect(posts).toHaveLength(0);
  expect((doseForm().getByLabelText('Amount') as HTMLInputElement).value).toBe('5');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ use_id: 'u2', amount: 5 });
});

test('dose: a chain that does not reach a dose says "changed again" and sends nothing (the walk follows every link the list holds; the real list holds only the entry in force, so a second replacement ends here too)', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  entries = [entry('u3', { supersedes_use_id: 'u2' }), entry('u2x', { supersedes_use_id: 'u1' })];
  doses = [dose('d9', 'u3', { amount: 7, written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  // u1 -> u2x is the only link from u1; u2x has no successor, so the walk ends there and u3's dose is not guessed to be ours.
  expect(await screen.findByText(/changed again while you were editing/)).toBeTruthy();
  expect(posts).toHaveLength(0);
  entries = [entry('u3', { supersedes_use_id: 'u2' }), entry('u2', { supersedes_use_id: 'u1' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('Dose amount: 7 g per day')).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('dose: when the entries cannot be read to follow a replaced entry, nothing is sent and the failed line shows', async () => {
  serve({ entries: [entry('u1')], doses: [dose('d1', 'u1')] });
  await show();
  openDose();
  doses = [dose('d9', 'u2')];
  const base = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => (String(url).includes('athlete-supplements') ? respond(500, {}) : base(url, init)));
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('two taps on Save correction in one moment send ONE request', async () => {
  serve({ numbers: [amounts('a1', '2026-11-03')] });
  let release: (value: Response) => void = () => undefined;
  const base = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => (init?.method === 'POST' ? new Promise<Response>((resolve) => { release = resolve; posts.push({ url: String(url), body: JSON.parse(String(init.body)) }); }) : base(url, init)));
  await show();
  openNumbers();
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Saving…' })); });
  expect(posts).toHaveLength(1);
  await act(async () => { release(respond(200, { ok: true })); });
});
