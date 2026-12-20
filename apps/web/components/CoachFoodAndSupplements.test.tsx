/**
 * @jest-environment jsdom
 */

/*
 * The coach's READ-ONLY "Food and supplements" section for the selected athlete (NUTRI-1 PR 9 / NUTRI-2 N2-11a, lane S4a; docs/current/NUTRI2_PLAN.md 2.7 and 4.4). Pinned: the four reads by
 * athlete id with the cookie; what was stored shown as stored ("Not reported" for a blank); who wrote each row ("Written by the athlete" / "Corrected by a coach on <date>"), the athlete's own earlier
 * words one press away and the body-mass note with the athlete's words FIRST; the dose amount and the server's check line VERBATIM; each part failing on its own (a 403 keeps its sentence, a failed
 * read is never "nothing recorded"); a part that is not exactly what its route promises refused whole; another athlete never shown the previous athlete's answer; and NO form: nothing to write here.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { COACH_NO_ACCESS, COACH_READ_FAILED } from '@/src/shared/coachFoodLines';

import CoachFoodAndSupplements from './CoachFoodAndSupplements';

type Body = unknown;
const respond = (status: number, body: Body): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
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
const amounts = (id: string, loggedOn: string, over: Record<string, unknown> = {}) => ({
  amount_id: id, logged_on: loggedOn, energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null, written_by: 'athlete', written_at: `${loggedOn}T15:00:00.000Z`, ...over,
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({
  use_id: id, product: 'Creatine monohydrate', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: null, timing: null, note: null, long_road_pick: null,
  written_by: 'athlete', written_at: '2026-11-01T15:00:00.000Z', athlete_version: null, ...over,
});
const dose = (useId: string, over: Record<string, unknown> = {}) => ({
  dose_id: `d-${useId}`, use_id: useId, amount: 4, unit: 'g', per: 'day', split: false, written_by: 'athlete', written_at: '2026-11-01T16:00:00.000Z',
  check: { status: 'inside', line: 'Inside the Long Road range. This compares numbers; it is not advice to take it.' }, ...over,
});

interface Answers { days?: Body; amounts?: Body; entries?: Body; doses?: Body }
const ok = (key: string, rows: unknown[]) => respond(200, { [key]: rows, more: false });
function serve(a: Answers = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.includes('athlete-intake-logs')) return (a.days as Response | undefined) ?? ok('days', []);
    if (u.includes('athlete-intake-amounts')) return (a.amounts as Response | undefined) ?? ok('days', []);
    if (u.includes('athlete-supplement-doses')) return (a.doses as Response | undefined) ?? respond(200, { doses: [], long_road: null, more: false });
    if (u.includes('athlete-supplements')) return (a.entries as Response | undefined) ?? ok('entries', []);
    return respond(404, {});
  });
}
async function show(athleteId = 'ath-1', name = 'Sam') {
  const view = render(<CoachFoodAndSupplements athleteId={athleteId} athleteName={name} />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return view;
}

test('the section is titled with the athlete\'s name and reads its four coach routes by athlete id with the cookie', async () => {
  serve();
  await show('ath-9', 'Sam Kowalski');
  expect(screen.getByRole('heading', { name: 'Food and supplements: Sam Kowalski' })).toBeTruthy();
  const urls = fetchMock.mock.calls.map(([url]) => String(url));
  for (const route of ['athlete-intake-logs', 'athlete-intake-amounts', 'athlete-supplements', 'athlete-supplement-doses']) {
    expect(urls.some((url) => url.includes(`/api/pilot/coach/${route}?athlete_id=ath-9`))).toBe(true);
  }
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include' });
  expect(screen.getAllByText('Nothing recorded for this athlete.')).toHaveLength(3);
});

test('the words: an athlete\'s day shows what was stored, "Not reported" for a blank, and "Written by the athlete"; no "See what" button', async () => {
  serve({ days: ok('days', [day('d1', '2026-11-03', { intake_before: 'Oats', hydration_note: '2 litres', body_mass_coach_note: 'Heavy this week' })]) });
  await show();
  const card = within(screen.getByTestId('coach-food-day'));
  expect(card.getByText('Before training: what you ate and drank: Oats')).toBeTruthy();
  expect(card.getByText('During training: Not reported')).toBeTruthy();
  expect(card.getByText('Hydration: 2 litres')).toBeTruthy();
  expect(card.getByText('Note for the coach about body mass: Heavy this week')).toBeTruthy();
  expect(card.getByTestId('written-by-athlete').textContent).toBe('Written by the athlete');
  expect(screen.queryByRole('button', { name: /See what/ })).toBeNull();
});

test('a day a COACH wrote: "Corrected by a coach on <date>", the body-mass note with the athlete\'s words FIRST and the correction under, and "See what Sam wrote" opens the athlete\'s own words', async () => {
  serve({
    days: ok('days', [day('d1', '2026-11-03', {
      intake_before: 'Coach words', body_mass_coach_note: 'Coach note', written_by: 'staff',
      athlete_version: { intake_before: 'My words', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: 'My own note' },
    })]),
  });
  await show();
  expect(screen.getByTestId('corrected-by-a-coach').textContent).toMatch(/^Corrected by a coach on \S+/);
  const own = screen.getByTestId('body-mass-note-athlete');
  const corrected = screen.getByTestId('body-mass-note-corrected');
  expect(own.textContent).toBe('Note for the coach about body mass (what Sam wrote): My own note');
  expect(corrected.textContent).toBe('Note for the coach about body mass (corrected): Coach note');
  expect(own.compareDocumentPosition(corrected) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByTestId('what-athlete-wrote')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what Sam wrote' }));
  expect(within(screen.getByTestId('what-athlete-wrote')).getByText('Before training: what you ate and drank: My words')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide what Sam wrote' }));
  expect(screen.queryByTestId('what-athlete-wrote')).toBeNull();
});

test('the numbers: the five labelled in the route\'s units, "Not reported" for a blank, and who wrote the row', async () => {
  serve({ amounts: ok('days', [amounts('a1', '2026-11-03', { energy_kcal: 2400, protein_g: 150.5 }), amounts('a2', '2026-11-02', { fluid_ml: 3000, written_by: 'staff' })]) });
  await show();
  const days = screen.getAllByTestId('coach-numbers-day');
  expect(within(days[0]).getByText('Energy (kcal): 2400')).toBeTruthy();
  expect(within(days[0]).getByText('Protein (g): 150.5')).toBeTruthy();
  expect(within(days[0]).getByText('Fat (g): Not reported')).toBeTruthy();
  expect(within(days[0]).getByTestId('written-by-athlete')).toBeTruthy();
  expect(within(days[1]).getByTestId('corrected-by-a-coach').textContent).toMatch(/^Corrected by a coach on /);
});

test('a numbers day a coach wrote carries the athlete\'s own earlier numbers one press away ("See what Sam wrote"); a staff day with none, and an athlete day, show no button; a version that is not the five numbers refuses the part', async () => {
  serve({
    amounts: ok('days', [
      amounts('a1', '2026-11-03', { energy_kcal: 2600, written_by: 'staff', athlete_version: { amount_id: 'a0', energy_kcal: 2500, protein_g: 155, carbohydrate_g: null, fat_g: null, fluid_ml: 3500, written_at: '2026-11-03T10:00:00.000Z' } }),
      amounts('a2', '2026-11-02', { energy_kcal: 1900, written_by: 'staff', athlete_version: null }),
      amounts('a3', '2026-11-01', { energy_kcal: 1800 }),
    ]),
  });
  await show();
  expect(screen.getAllByRole('button', { name: 'See what Sam wrote' })).toHaveLength(1);
  expect(screen.queryByTestId('what-athlete-wrote-numbers')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what Sam wrote' }));
  const own = within(screen.getByTestId('what-athlete-wrote-numbers'));
  expect(own.getByText('What Sam wrote')).toBeTruthy();
  expect(own.getByText('Energy (kcal): 2500')).toBeTruthy();
  expect(own.getByText('Protein (g): 155')).toBeTruthy();
  expect(own.getByText('Carbohydrate (g): Not reported')).toBeTruthy();
  expect(own.getByText('Fluid (ml): 3500')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide what Sam wrote' }));
  expect(screen.queryByTestId('what-athlete-wrote-numbers')).toBeNull();
});

test('an empty {} numbers version is refused whole too: no button over five "Not reported"', async () => {
  serve({ amounts: ok('days', [amounts('a1', '2026-11-03', { written_by: 'staff', athlete_version: {} })]) });
  await show();
  expect(screen.queryByTestId('coach-numbers-day')).toBeNull();
  expect(screen.queryByRole('button', { name: 'See what Sam wrote' })).toBeNull();
});

test('a numbers version of the wrong type is refused whole, never shown in part', async () => {
  serve({ amounts: ok('days', [amounts('a1', '2026-11-03', { written_by: 'staff', athlete_version: { energy_kcal: 'lots' } })]) });
  await show();
  expect(screen.queryByTestId('coach-numbers-day')).toBeNull();
});

test('the supplements: the stored words, the dose amount and the SERVER\'S check line verbatim under "Dose check", and a coach-written dose says so', async () => {
  serve({
    entries: ok('entries', [entry('u1', { dose_text: '3 g', timing: 'before', batch_number: 'B-7', ended_on: '2026-11-09', note: 'with water' }), entry('u2', { product: 'Caffeine' })]),
    doses: respond(200, { doses: [dose('u1', { amount: 6, split: true, written_by: 'staff', check: { status: 'outside', line: 'Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.' } })], long_road: null, more: false }),
  });
  await show();
  const [first, second] = screen.getAllByTestId('coach-supplement-entry');
  expect(within(first).getByText('Product: Creatine monohydrate')).toBeTruthy();
  expect(within(first).getByText('When: Before training')).toBeTruthy();
  expect(within(first).getByText('Batch number: B-7')).toBeTruthy();
  expect(within(first).getByText('Dose amount: 6 g per day, split dose')).toBeTruthy();
  expect(within(first).getByTestId('coach-dose-check-line').textContent).toBe('Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.');
  expect(within(first).getByTestId('dose-corrected-by-a-coach')).toBeTruthy();
  expect(within(second).queryByTestId('coach-dose')).toBeNull();
  expect(within(second).getByText('Dose: Not reported')).toBeTruthy();
});

test('a dose a coach wrote carries the athlete\'s own earlier dose one press away ("See what Sam wrote"), with no check on it; a staff dose with none, and an athlete dose, show no button; a version that is not a whole dose refuses the part', async () => {
  const version = { amount: 3.5, unit: 'g', per: 'day', split: true };
  serve({
    entries: ok('entries', [entry('u1'), entry('u2', { product: 'Caffeine' }), entry('u3', { product: 'Zinc' })]),
    doses: respond(200, { doses: [
      dose('u1', { amount: 6, written_by: 'staff', athlete_version: version }),
      dose('u2', { amount: 2, written_by: 'staff', athlete_version: null }),
      dose('u3', { amount: 1, athlete_version: version }),
    ], long_road: null, more: false }),
  });
  await show();
  // The dose's button is named apart from the entry words' ("See what Sam wrote"), from an existing word, so a screen reader can tell them apart.
  expect(screen.getAllByRole('button', { name: 'See what Sam wrote: Dose amount' })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'See what Sam wrote' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what Sam wrote: Dose amount' }));
  const own = within(screen.getByTestId('what-athlete-wrote-dose'));
  expect(own.getByText('What Sam wrote')).toBeTruthy();
  expect(own.getByText('Dose amount: 3.5 g per day, split dose')).toBeTruthy();
  expect(screen.getAllByTestId('coach-dose-check-line')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'Hide what Sam wrote: Dose amount' }));
  expect(screen.queryByTestId('what-athlete-wrote-dose')).toBeNull();
});

test('a dose version of the wrong type or shape refuses the dose part whole, and the entries still show', async () => {
  serve({
    entries: ok('entries', [entry('u1')]),
    doses: respond(200, { doses: [dose('u1', { written_by: 'staff', athlete_version: {} })], long_road: null, more: false }),
  });
  await show();
  expect(screen.getByTestId('coach-supplement-entry')).toBeTruthy();
  expect(screen.queryByTestId('coach-dose')).toBeNull();
  expect(screen.queryByRole('button', { name: /^See what Sam wrote/ })).toBeNull();
});

test('an entry a coach wrote carries the athlete\'s own earlier entry one press away', async () => {
  serve({
    entries: ok('entries', [entry('u1', {
      product: 'Coach product', written_by: 'staff',
      athlete_version: { product: 'My product', batch_number: null, started_on: '2026-11-01', ended_on: null, dose_text: null, timing: null, note: null },
    })]),
  });
  await show();
  expect(screen.getByTestId('corrected-by-a-coach')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'See what Sam wrote' }));
  expect(within(screen.getByTestId('what-athlete-wrote')).getByText('Product: My product')).toBeTruthy();
});

test('each part fails on its OWN: a 403 keeps its sentence, a failed read says it is not a statement that nothing is recorded, and the other parts still show', async () => {
  serve({
    days: respond(403, {}),
    amounts: respond(500, {}),
    entries: ok('entries', [entry('u1')]),
  });
  await show();
  expect(screen.getByText(COACH_NO_ACCESS)).toBeTruthy();
  expect(screen.getByText(COACH_READ_FAILED)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try loading the numbers again' })).toBeTruthy();
  expect(screen.getByText('Product: Creatine monohydrate')).toBeTruthy();
  // The two failed parts never say "Nothing recorded" (only the part that really is empty may; here there is none).
  expect(screen.queryByText('Nothing recorded for this athlete.')).toBeNull();
});

test('the dose amounts failing while the entries load: the entries show with one line saying the doses could not be loaded', async () => {
  serve({ entries: ok('entries', [entry('u1')]), doses: respond(500, {}) });
  await show();
  expect(screen.getByText('Product: Creatine monohydrate')).toBeTruthy();
  expect(screen.getByText('The dose amounts could not be loaded.')).toBeTruthy();
});

test('a part that is not exactly what its route promises is refused whole (a row with no writer, a number that is text, a dose with no check line): never shown in part', async () => {
  const { written_by: _drop, ...noWriter } = day('d1', '2026-11-03', { intake_before: 'Hidden' });
  void _drop;
  serve({
    days: ok('days', [noWriter]),
    amounts: ok('days', [amounts('a1', '2026-11-03', { energy_kcal: '2400' })]),
    entries: ok('entries', [entry('u1')]),
    doses: respond(200, { doses: [dose('u1', { check: null })], long_road: null, more: false }),
  });
  await show();
  expect(screen.queryByText(/Hidden/)).toBeNull();
  expect(screen.queryByText(/2400/)).toBeNull();
  expect(screen.getAllByText(COACH_READ_FAILED)).toHaveLength(2);
  expect(screen.getByText('The dose amounts could not be loaded.')).toBeTruthy();
  expect(screen.getByText('Product: Creatine monohydrate')).toBeTruthy();
});

test('only OWN keys count as a timing, unit or per: an inherited name ("constructor", "toString") makes that part unreadable, never shown', async () => {
  serve({ entries: ok('entries', [entry('u1', { timing: 'constructor' })]) });
  const first = await show();
  expect(screen.queryByText('Product: Creatine monohydrate')).toBeNull();
  expect(screen.getByText(COACH_READ_FAILED)).toBeTruthy();
  first.unmount();
  for (const bad of [{ unit: 'toString' }, { per: 'hasOwnProperty' }]) {
    serve({ entries: ok('entries', [entry('u1')]), doses: respond(200, { doses: [dose('u1', bad)], long_road: null, more: false }) });
    const view = await show();
    expect(screen.getByText('Product: Creatine monohydrate')).toBeTruthy();
    expect(screen.getByText('The dose amounts could not be loaded.')).toBeTruthy();
    expect(screen.queryByTestId('coach-dose')).toBeNull();
    view.unmount();
  }
});

test('a different athlete is never shown the previous athlete\'s answer: it reads as loading until its own answer lands', async () => {
  let release: (value: Response) => void = () => undefined;
  serve({ days: ok('days', [day('d1', '2026-11-03', { intake_before: 'Sam\'s oats' })]) });
  const view = await show('ath-1', 'Sam');
  expect(screen.getByText('Before training: what you ate and drank: Sam\'s oats')).toBeTruthy();
  fetchMock.mockImplementation((url: string) => (String(url).includes('athlete-intake-logs') ? new Promise<Response>((resolve) => { release = resolve; }) : Promise.resolve(respond(200, { entries: [], doses: [], days: [], more: false }))));
  view.rerender(<CoachFoodAndSupplements athleteId="ath-2" athleteName="Alex" />);
  expect(screen.queryByText(/Sam's oats/)).toBeNull();
  expect(screen.getByText(/Loading the food and fluid words/)).toBeTruthy();
  await act(async () => { release(ok('days', [day('d2', '2026-11-03', { intake_before: 'Alex\'s rice' })])); });
  expect(await screen.findByText('Before training: what you ate and drank: Alex\'s rice')).toBeTruthy();
});

test('more than 14 days: the newest 14 are listed and the older ones are said to be left out', async () => {
  const many = Array.from({ length: 16 }, (_, i) => day(`d${i}`, `2026-11-${String(30 - i).padStart(2, '0')}`, { intake_before: `Day ${i}` }));
  serve({ days: ok('days', many) });
  await show();
  expect(screen.getAllByTestId('coach-food-day')).toHaveLength(14);
  expect(screen.getByText('Older entries are not shown here.')).toBeTruthy();
});

test('who corrected: a staff row the server NAMED reads "Corrected by <name> on <date>" on every part (day, numbers, entry, dose); a staff row with no name (null or absent) reads "a coach"; the athlete\'s own row is unchanged; a name of the wrong type refuses that part', async () => {
  serve({
    days: ok('days', [day('d1', '2026-11-03', { written_by: 'staff', written_by_name: 'Coach Jordan Rivera' }), day('d2', '2026-11-02', { written_by: 'staff', written_by_name: null }), day('d3', '2026-11-01')]),
    amounts: ok('days', [amounts('a1', '2026-11-03', { written_by: 'staff', written_by_name: 'Coach Jordan Rivera' })]),
    entries: ok('entries', [entry('u1', { written_by: 'staff', written_by_name: 'Coach Sam Ortiz' })]),
    doses: respond(200, { doses: [dose('u1', { written_by: 'staff', written_by_name: 'Coach Pat Lee' })], long_road: null, more: false }),
  });
  await show();
  const days = screen.getAllByTestId('coach-food-day');
  expect(within(days[0]).getByTestId('corrected-by-a-coach').textContent).toMatch(/^Corrected by Coach Jordan Rivera on /);
  expect(within(days[1]).getByTestId('corrected-by-a-coach').textContent).toMatch(/^Corrected by a coach on /);
  expect(within(days[2]).getByTestId('written-by-athlete').textContent).toBe('Written by the athlete');
  expect(within(screen.getByTestId('coach-numbers-day')).getByTestId('corrected-by-a-coach').textContent).toMatch(/^Corrected by Coach Jordan Rivera on /);
  const supplement = within(screen.getByTestId('coach-supplement-entry'));
  expect(supplement.getAllByTestId('corrected-by-a-coach')[0].textContent).toMatch(/^Corrected by Coach Sam Ortiz on /);
  expect(supplement.getByTestId('dose-corrected-by-a-coach').textContent).toMatch(/^Corrected by Coach Pat Lee on /);
});

test('a written_by_name of the wrong type means that part is not what the route promises: it is refused, never shown in part', async () => {
  serve({ days: ok('days', [day('d1', '2026-11-03', { written_by: 'staff', written_by_name: 5 })]) });
  await show();
  expect(screen.getAllByText(COACH_READ_FAILED).length).toBeGreaterThan(0);
  expect(screen.queryAllByTestId('coach-food-day')).toHaveLength(0);
});

test('it only READS until a coach presses Correct: the one control is a Correct button per food day, per numbers day, per entry and per dose, no text box, and every request is a GET', async () => {
  serve({
    days: ok('days', [day('d1', '2026-11-03', { intake_before: 'x' })]),
    amounts: ok('days', [amounts('a1', '2026-11-03', { energy_kcal: 1 })]),
    entries: ok('entries', [entry('u1')]),
    doses: respond(200, { doses: [dose('u1')], long_road: null, more: false }),
  });
  await show();
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([expect.stringMatching(/^Correct: /), expect.stringMatching(/^Correct: Numbers /), 'Correct: Dose amount Creatine monohydrate', 'Correct: Creatine monohydrate']);
  expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  expect(fetchMock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
});

test('it adds no judgement: no total, band, score, ready or warning word beside what was stored', async () => {
  serve({
    days: ok('days', [day('d1', '2026-11-03', { intake_before: 'Rice' })]),
    amounts: ok('days', [amounts('a1', '2026-11-03', { energy_kcal: 2400, protein_g: 150 })]),
  });
  const view = await show();
  expect(view.container.textContent).not.toMatch(/total|target|goal|band|score|ready|warning|limit|%|average/i);
});
