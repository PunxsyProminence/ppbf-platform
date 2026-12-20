/**
 * @jest-environment jsdom
 */

/*
 * The coach's CORRECT forms for the athlete's words on the Food and supplements section (NUTRI-2 N2-11a, lane S4d; docs/current/NUTRI2_PLAN.md 2.7). Pinned: the form opens FILLED from the stored row and says boxes left
 * empty are cleared; the POST carries the WHOLE day or entry (an emptied box as null, the Long Road pick carried through); the server's own refusal words with the typing kept; a re-read before every save (a day or entry
 * changed meanwhile: nothing sent, "Changed by <the athlete | a coach> on <date>:" and the words now in force, the typing kept, the form now corrects THAT row, one explicit Save after); a failed re-read sends nothing;
 * a section-level "Saved." that survives the re-read; one request per double tap; Cancel closes the form.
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

const day = (id: string, loggedOn: string, over: Record<string, unknown> = {}) => ({
  intake_id: id, logged_on: loggedOn, intake_before: null, intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: null,
  written_by: 'athlete', written_at: `${loggedOn}T15:00:00.000Z`, athlete_version: null, ...over,
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({
  use_id: id, product: 'Creatine monohydrate', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: '3 g', timing: 'after', note: null, long_road_pick: 'Creatine monohydrate',
  written_by: 'athlete', written_at: '2026-11-01T15:00:00.000Z', athlete_version: null, supersedes_use_id: null, ...over,
});

let days: unknown[];
let entries: unknown[];
const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
let onPost: (url: string, body: Record<string, unknown>) => Response = () => respond(200, { ok: true });
function serve(initialDays: unknown[], initialEntries: unknown[]) {
  days = initialDays;
  entries = initialEntries;
  posts.length = 0;
  onPost = () => respond(200, { ok: true });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push({ url: u, body });
      return onPost(u, body);
    }
    if (u.includes('athlete-intake-logs')) return respond(200, { days, more: false });
    if (u.includes('athlete-intake-amounts')) return respond(200, { days: [], more: false });
    if (u.includes('athlete-supplement-doses')) return respond(200, { doses: [], long_road: null, more: false });
    if (u.includes('athlete-supplements')) return respond(200, { entries, more: false });
    return respond(404, {});
  });
}
async function show() {
  const view = render(<CoachFoodAndSupplements athleteId="ath-1" athleteName="Sam" />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return view;
}
const dayForm = () => within(screen.getByTestId('coach-correct-day-form'));
const entryForm = () => within(screen.getByTestId('coach-correct-entry-form'));
const saveCorrection = () => screen.getByRole('button', { name: 'Save correction' }) as HTMLButtonElement;

test('a day: Correct opens the form FILLED from the stored words, says empty boxes are cleared, and Cancel closes it', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats', hydration_note: '2 litres', body_mass_coach_note: 'Heavy this week' })], []);
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  const form = dayForm();
  expect((form.getByLabelText('Before training: what you ate and drank') as HTMLTextAreaElement).value).toBe('Oats');
  expect((form.getByLabelText('Note for the coach about body mass') as HTMLTextAreaElement).value).toBe('Heavy this week');
  expect((form.getByLabelText('During training') as HTMLTextAreaElement).value).toBe('');
  expect(form.getByText('Boxes left empty are cleared.')).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByTestId('coach-correct-day-form')).toBeNull();
  expect(posts).toHaveLength(0);
});

test('a day: Save correction posts the WHOLE corrected day (an emptied box as null) to the coach route naming the row, then reads again and says Saved at the section level', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats', hydration_note: '2 litres' })], []);
  onPost = () => {
    days = [day('d2', '2026-11-03', { intake_before: 'Oats and eggs', written_by: 'staff' })];
    return respond(200, { day: {} });
  };
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  const form = dayForm();
  fireEvent.change(form.getByLabelText('Before training: what you ate and drank'), { target: { value: 'Oats and eggs' } });
  fireEvent.change(form.getByLabelText('Hydration'), { target: { value: '   ' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].url).toContain('/api/pilot/coach/athlete-intake-logs');
  expect(posts[0].body).toEqual({ athlete_id: 'ath-1', corrects_intake_id: 'd1', intake_before: 'Oats and eggs', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: null });
  expect((await screen.findByTestId('coach-food-saved')).textContent).toBe('Saved.');
  expect(await screen.findByTestId('corrected-by-a-coach')).toBeTruthy();
  expect(screen.queryByTestId('coach-correct-day-form')).toBeNull();
});

test('a day: the server\'s refusal shows verbatim with the typing kept', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats' })], []);
  onPost = () => respond(403, { error: 'Only a coach can correct a day.' });
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  fireEvent.change(dayForm().getByLabelText('After training'), { target: { value: 'Pasta' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('Only a coach can correct a day.')).toBeTruthy();
  expect((dayForm().getByLabelText('After training') as HTMLTextAreaElement).value).toBe('Pasta');
});

test('a day changed meanwhile: nothing is sent, "Changed by the athlete on <date>:" and the words now in force show, the typing is kept, and one explicit Save corrects THAT row', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats' })], []);
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  fireEvent.change(dayForm().getByLabelText('After training'), { target: { value: 'Pasta' } });
  days = [day('d9', '2026-11-03', { intake_before: 'Toast', tolerance_note: 'Felt fine' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText(/^Changed by the athlete on .*:$/)).toBeTruthy();
  expect(changed.getByText('Before training: what you ate and drank: Toast')).toBeTruthy();
  expect(changed.getByText('How it sat with you: Felt fine').tagName).toBe('P');
  expect(posts).toHaveLength(0);
  expect((dayForm().getByLabelText('After training') as HTMLTextAreaElement).value).toBe('Pasta');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ corrects_intake_id: 'd9', intake_after: 'Pasta', intake_before: 'Oats' });
});

test('a day or entry changed meanwhile by a coach the server NAMED reads "Changed by <name> on <date>:" (an unnamed coach stays "a coach")', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats' })], [entry('u1')]);
  await show();
  fireEvent.click(screen.getAllByRole('button', { name: /^Correct: / })[0]);
  days = [day('d2', '2026-11-03', { written_by: 'staff', written_by_name: 'Coach Jordan Rivera' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/^Changed by Coach Jordan Rivera on .*:$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  entries = [entry('u2', { supersedes_use_id: 'u1', written_by: 'staff', written_by_name: 'Coach Sam Ortiz' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/^Changed by Coach Sam Ortiz on .*:$/)).toBeTruthy();
});

test('a day corrected by a coach meanwhile reads "Changed by a coach"; a re-read that FAILS sends nothing and says it could not save', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats' })], []);
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  days = [day('d2', '2026-11-03', { written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect((await screen.findByText(/^Changed by a coach on .*:$/))).toBeTruthy();
  fetchMock.mockImplementation(async () => respond(500, {}));
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('an entry: the form opens filled, posts the WHOLE entry to the coach route naming it with the Long Road pick carried through, an emptied box as null', async () => {
  serve([], [entry('u1', { batch_number: 'B-12', note: 'With food' })]);
  onPost = () => {
    entries = [entry('u2', { dose_text: '5 g', supersedes_use_id: 'u1', written_by: 'staff' })];
    return respond(200, { entry: {} });
  };
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  const form = entryForm();
  expect((form.getByLabelText('Product') as HTMLInputElement).value).toBe('Creatine monohydrate');
  expect((form.getByLabelText('When') as HTMLSelectElement).value).toBe('after');
  expect((form.getByLabelText('Batch number') as HTMLInputElement).value).toBe('B-12');
  expect((form.getByLabelText('Started on') as HTMLInputElement).value).toBe('2026-11-01');
  fireEvent.change(form.getByLabelText('Dose'), { target: { value: '5 g' } });
  fireEvent.change(form.getByLabelText('Note'), { target: { value: '' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].url).toContain('/api/pilot/coach/athlete-supplements');
  expect(posts[0].body).toEqual({ athlete_id: 'ath-1', corrects_use_id: 'u1', product: 'Creatine monohydrate', batch_number: 'B-12', dose_text: '5 g', timing: 'after', started_on: '2026-11-01', ended_on: null, note: null, long_road_pick: 'Creatine monohydrate' });
  expect((await screen.findByTestId('coach-food-saved')).textContent).toBe('Saved.');
});

test('an entry corrected meanwhile (the list now holds the entry that replaced it): nothing is sent, "Changed by ..." and its words show, the typing is kept, and the next Save corrects the NEW entry', async () => {
  serve([], [entry('u1')]);
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  fireEvent.change(entryForm().getByLabelText('Batch number'), { target: { value: 'MINE' } });
  entries = [entry('u2', { dose_text: '6 g', supersedes_use_id: 'u1', written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText(/^Changed by a coach on .*:$/)).toBeTruthy();
  expect(changed.getByText('Dose: 6 g')).toBeTruthy();
  expect(posts).toHaveLength(0);
  expect((entryForm().getByLabelText('Batch number') as HTMLInputElement).value).toBe('MINE');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ corrects_use_id: 'u2', batch_number: 'MINE' });
});

test('changing the product clears the Long Road match: the pick is sent only while the product still is that Long Road name (normalised), and the form says so', async () => {
  serve([], [entry('u1')]);
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  expect(screen.queryByTestId('coach-correct-pick-cleared')).toBeNull();
  fireEvent.change(entryForm().getByLabelText('Product'), { target: { value: '  CREATINE   monohydrate ' } });
  expect(screen.queryByTestId('coach-correct-pick-cleared')).toBeNull();
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body.long_road_pick).toBe('Creatine monohydrate');
  fireEvent.click(await screen.findByRole('button', { name: 'Correct: Creatine monohydrate' }));
  fireEvent.change(entryForm().getByLabelText('Product'), { target: { value: 'Brand X creatine' } });
  expect(screen.getByTestId('coach-correct-pick-cleared').textContent).toBe('Changing the product clears its Long Road match.');
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1].body).toMatchObject({ product: 'Brand X creatine', long_road_pick: null });
});

test('an entry changed meanwhile by someone who also changed its Long Road match: after the retarget the correction carries the NEW row\'s pick (never the stale one), and the changed words show the match', async () => {
  serve([], [entry('u1')]);
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  entries = [entry('u2', { product: 'Caffeine', long_road_pick: 'Caffeine', supersedes_use_id: 'u1' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  const changed = within(await screen.findByTestId('coach-correct-changed'));
  expect(changed.getByText('Long Road match: Caffeine')).toBeTruthy();
  fireEvent.change(entryForm().getByLabelText('Product'), { target: { value: 'Caffeine' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ corrects_use_id: 'u2', product: 'Caffeine', long_road_pick: 'Caffeine' });
});

test('a second change after the retarget is followed too: A replaced by B (Changed by), then B replaced by C (Changed by again), and the next Save goes to C', async () => {
  serve([], [entry('u1')]);
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  entries = [entry('u2', { dose_text: '4 g', supersedes_use_id: 'u1', written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('Dose: 4 g')).toBeTruthy();
  entries = [entry('u3', { dose_text: '5 g', supersedes_use_id: 'u2' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('Dose: 5 g')).toBeTruthy();
  expect(screen.queryByText(/changed again while you were editing/)).toBeNull();
  expect(posts).toHaveLength(0);
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].body).toMatchObject({ corrects_use_id: 'u3' });
});

test('an entry whose chain cannot be followed at all (neither it nor a successor is listed) sends nothing and says what to do', async () => {
  serve([], [entry('u1')]);
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  entries = [entry('u9', { supersedes_use_id: 'u8', written_by: 'staff' })];
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText(/changed again while you were editing/)).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('an emptied product goes as null so the SERVER\'s words refuse it; the form stays', async () => {
  serve([], [entry('u1')]);
  onPost = () => respond(400, { error: 'product is required.' });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Correct: Creatine monohydrate' }));
  fireEvent.change(entryForm().getByLabelText('Product'), { target: { value: '' } });
  await act(async () => { fireEvent.click(saveCorrection()); });
  expect(await screen.findByText('product is required.')).toBeTruthy();
  expect(screen.getByTestId('coach-correct-entry-form')).toBeTruthy();
});

test('two taps on Save correction in one moment send ONE request', async () => {
  serve([day('d1', '2026-11-03', { intake_before: 'Oats' })], []);
  let release: (value: Response) => void = () => undefined;
  const base = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => (init?.method === 'POST' ? new Promise<Response>((resolve) => { release = resolve; posts.push({ url: String(url), body: JSON.parse(String(init.body)) }); }) : base(url, init)));
  await show();
  fireEvent.click(screen.getByRole('button', { name: /^Correct: / }));
  await act(async () => { fireEvent.click(saveCorrection()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Saving…' })); });
  expect(posts).toHaveLength(1);
  await act(async () => { release(respond(200, { ok: true })); });
});
