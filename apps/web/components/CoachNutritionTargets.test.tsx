/**
 * @jest-environment jsdom
 */

/*
 * The coach's "Targets and meal plan" section for the selected athlete (NUTRI-2 N2-11a, lane S4b; docs/current/NUTRI2_PLAN.md 4.4). Pinned: the read of what is in force with who set it and why (names and reasons as the
 * route returns them), stored numbers as stored; one mini-form per target whose method is ALWAYS coach_entered, that proposes no number, that can SET only with a number and a reason and CLEAR only through the
 * explicit Clear with a reason (a blank form can never clear a target); the meal plan and the sleep target saved and withdrawn / cleared; the server's own words on a refusal with the typing kept; a reload after each
 * save; a 403 with no forms, a failed read that is never "no target set", another athlete never shown the previous answer; one request per double tap.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { COACH_NO_ACCESS, COACH_READ_FAILED } from '@/src/shared/coachTargetLines';

import CoachNutritionTargets from './CoachNutritionTargets';

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const KINDS = ['energy_kcal_day', 'protein_g_kg_day', 'carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day'] as const;
const target = (kind: string, min: number | null, max: number | null, over: Record<string, unknown> = {}) => ({
  target_id: `t-${kind}-${min}-${max}`, athlete_id: 'ath-1', kind, value_min: min, value_max: max, method: 'coach_entered', source_key: 'coach', reason: 'Cutting plan',
  set_by_account_id: 'acct-1', set_by_role: 'coach', set_at: '2026-11-02T15:00:00.000Z', set_by_name: 'Coach Dana', ...over,
});
const plan = (over: Record<string, unknown> = {}) => ({
  ok: true, athlete_is_minor: false, target_kinds: KINDS, target_methods: ['coach_entered', 'equation_helper'],
  targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null },
  target_history: [], meal_plan: null, meal_plan_ended: false, meal_plan_not_started: false, meal_plan_history: [], sleep_target: null, sleep_target_history: [], ...over,
});
const mealRow = (id: string, text: string | null, startsOn: string, endsOn: string | null) => ({ plan_id: id, athlete_id: 'ath-1', plan_text: text, starts_on: startsOn, ends_on: endsOn, set_by_account_id: 'a', set_by_role: 'coach', set_at: '2026-11-02T15:00:00.000Z', set_by_name: 'Coach Dana' });
const sleepRow = (id: string, min: number | null, max: number | null) => ({ target_id: id, athlete_id: 'ath-1', min_hours: min, max_hours: max, source_key: 'coach', reason: 'Late classes', set_by_account_id: 'a', set_by_role: 'coach', set_at: '2026-11-02T15:00:00.000Z', set_by_name: 'Coach Dana' });

let current: unknown;
const posts: Array<Record<string, unknown>> = [];
function serve(initial: unknown, onPost: (body: Record<string, unknown>) => Response | Promise<Response> = () => respond(200, { ok: true })) {
  current = initial;
  posts.length = 0;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return onPost(body);
    }
    return respond(200, current);
  });
}
const gets = () => fetchMock.mock.calls.filter(([, init]) => init?.method !== 'POST').length;
async function show(athleteId = 'ath-1', name = 'Sam') {
  const view = render(<CoachNutritionTargets athleteId={athleteId} athleteName={name} />);
  await screen.findByRole('heading', { name: `Targets and meal plan: ${name}` });
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  return view;
}
const kindBox = (kind: string) => within(screen.getByTestId(`coach-target-${kind}`));

test('reads one route by athlete id with the cookie; nothing set reads "No target set" for each, "No meal plan" and "No sleep target set"', async () => {
  serve(plan());
  await show('ath-7');
  expect(String(fetchMock.mock.calls[0][0])).toContain('/api/pilot/coach/athlete-nutrition-targets?athlete_id=ath-7');
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include' });
  expect(screen.getAllByText('No target set')).toHaveLength(5);
  expect(screen.getByText('No meal plan')).toBeTruthy();
  expect(screen.getByText('No sleep target set')).toBeTruthy();
});

test('what is in force: each range as stored in its own units (a decimal stays a decimal), with who set it, when and why', async () => {
  serve(plan({ targets: {
    energy_kcal_day: target('energy_kcal_day', 2200, 2600),
    protein_g_kg_day: target('protein_g_kg_day', 1.6, 2.2),
    carbohydrate_g_kg_day: null,
    fat_g_kg_day: null,
    fluid_ml_day: target('fluid_ml_day', 3000, null, { reason: 'Hot gym' }),
  } }));
  await show();
  expect(screen.getByTestId('coach-target-range-energy_kcal_day').textContent).toBe('2200–2600 kcal a day');
  expect(screen.getByTestId('coach-target-range-protein_g_kg_day').textContent).toBe('1.6–2.2 g/kg a day');
  expect(screen.getByTestId('coach-target-range-fluid_ml_day').textContent).toBe('at least 3000 ml a day');
  expect(kindBox('protein_g_kg_day').getByText(/^Set by Coach Dana on /)).toBeTruthy();
  expect(kindBox('fluid_ml_day').getByText('Reason: Hot gym')).toBeTruthy();
  expect(kindBox('carbohydrate_g_kg_day').getByText('No target set')).toBeTruthy();
});

test('"Set target" opens a BLANK form (no number is proposed); Save needs a reason AND at least one number; it posts coach_entered with the typed numbers, then reads again', async () => {
  serve(plan(), () => {
    current = plan({ targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 1.6, null, { reason: 'Weight class plan' }) } });
    return respond(200, { ok: true });
  });
  await show();
  fireEvent.click(kindBox('protein_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-protein_g_kg_day'));
  expect((form.getByLabelText('Minimum') as HTMLInputElement).value).toBe('');
  expect((form.getByLabelText('Maximum') as HTMLInputElement).value).toBe('');
  const save = () => form.getAllByRole('button', { name: 'Set target' }).find((button) => button.className.includes('btn') && !button.className.includes('ghost')) as HTMLButtonElement;
  expect(save().disabled).toBe(true);
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: ' Weight class plan ' } });
  expect(save().disabled).toBe(true);
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1.6' } });
  expect(save().disabled).toBe(false);
  const before = gets();
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ action: 'set_target', kind: 'protein_g_kg_day', value_min: 1.6, value_max: null, method: 'coach_entered', reason: 'Weight class plan', athlete_id: 'ath-1' });
  // One read just before the save (the changed-row check) and one after it.
  await waitFor(() => expect(gets()).toBe(before + 2));
  expect(await screen.findByTestId('coach-target-range-protein_g_kg_day')).toBeTruthy();
  expect(screen.getByTestId('coach-target-range-protein_g_kg_day').textContent).toBe('at least 1.6 g/kg a day');
});

test('a blank form can never clear a target: with both numbers blank Save stays off; CLEARING is only the explicit "Clear target" with a reason, posting both null', async () => {
  serve(plan({ targets: { ...plan().targets, energy_kcal_day: target('energy_kcal_day', 2200, 2600) } }));
  await show();
  fireEvent.click(kindBox('energy_kcal_day').getByRole('button', { name: /^Set target/ }));
  const setForm = within(screen.getByTestId('coach-target-form-energy_kcal_day'));
  fireEvent.change(setForm.getByLabelText('Minimum'), { target: { value: '' } });
  fireEvent.change(setForm.getByLabelText('Maximum'), { target: { value: '' } });
  fireEvent.change(setForm.getByLabelText('Reason (required)'), { target: { value: 'x' } });
  const saveButtons = setForm.getAllByRole('button', { name: 'Set target' });
  expect(saveButtons.every((button) => (button as HTMLButtonElement).disabled || button.className.includes('ghost'))).toBe(true);
  fireEvent.click(setForm.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(kindBox('energy_kcal_day').getByRole('button', { name: /^Clear target/ }));
  const clear = within(screen.getByTestId('coach-target-form-energy_kcal_day'));
  expect(clear.queryByLabelText('Minimum')).toBeNull();
  const confirm = () => clear.getAllByRole('button', { name: 'Clear target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  expect(confirm().disabled).toBe(true);
  fireEvent.change(clear.getByLabelText('Reason (required)'), { target: { value: 'Plan ended' } });
  await act(async () => { fireEvent.click(confirm()); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ action: 'set_target', kind: 'energy_kcal_day', value_min: null, value_max: null, method: 'coach_entered', reason: 'Plan ended', athlete_id: 'ath-1' });
});

test('a refusal shows the SERVER\'s words verbatim and keeps the typing; a value that is not a plain number goes to the server as typed', async () => {
  serve(plan(), () => respond(400, { error: 'value_min must be a number, or null' }));
  await show();
  fireEvent.click(kindBox('fat_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-fat_g_kg_day'));
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1,2' } });
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'Because' } });
  const save = form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  await act(async () => { fireEvent.click(save); });
  expect((await screen.findByRole('alert')).textContent).toBe('value_min must be a number, or null');
  expect(posts[0]).toMatchObject({ value_min: '1,2' });
  expect((form.getByLabelText('Minimum') as HTMLInputElement).value).toBe('1,2');
  expect((form.getByLabelText('Reason (required)') as HTMLTextAreaElement).value).toBe('Because');
});

test('".5" and "5." are numbers (one parse for every number box) in a target and the sleep band; "1,2" still goes as typed text', async () => {
  serve(plan());
  await show();
  fireEvent.click(kindBox('fat_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-fat_g_kg_day'));
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '.5' } });
  fireEvent.change(form.getByLabelText('Maximum'), { target: { value: '1.' } });
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'r' } });
  const save = form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  await act(async () => { fireEvent.click(save); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ value_min: 0.5, value_max: 1 });
  const sleep = within(screen.getByTestId('coach-sleep'));
  fireEvent.change(sleep.getByLabelText('Minimum hours'), { target: { value: '7.5' } });
  fireEvent.change(sleep.getByLabelText('Maximum hours'), { target: { value: '9,5' } });
  fireEvent.change(sleep.getByLabelText('Reason (required)'), { target: { value: 'r' } });
  await act(async () => { fireEvent.click(sleep.getByRole('button', { name: 'Save sleep target' })); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toMatchObject({ min_hours: 7.5, max_hours: '9,5' });
});

test('the section-level "Saved." is cleared by the next interaction (a click or typing), so it never sits beside a later error or an old row', async () => {
  serve(plan());
  await show();
  fireEvent.click(kindBox('fat_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-fat_g_kg_day'));
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1' } });
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'r' } });
  const save = form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  await act(async () => { fireEvent.click(save); });
  expect((await screen.findByTestId('coach-targets-saved')).textContent).toBe('Saved.');
  fireEvent.click(kindBox('protein_g_kg_day').getByRole('button', { name: /^Set target/ }));
  expect(screen.queryByTestId('coach-targets-saved')).toBeNull();
});

test('a setter the server could not name (set_by_name null) reads "Set by a coach on <date>" on a target, the meal plan and the sleep target, and "Changed by a coach" in the re-read guard; a name of the wrong type refuses the whole read', async () => {
  serve(plan({
    targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 1.6, 2.2, { set_by_name: null }) },
    meal_plan: { ...mealRow('m-1', 'Old plan', '2026-02-01', null), set_by_name: null },
    sleep_target: { ...sleepRow('s-1', 8, 9), set_by_name: null },
  }));
  await show();
  expect(kindBox('protein_g_kg_day').getByText(/^Set by a coach on /)).toBeTruthy();
  expect(within(screen.getByTestId('coach-meal-plan')).getByText(/^Set by a coach on /)).toBeTruthy();
  expect(within(screen.getByTestId('coach-sleep')).getByText(/^Set by a coach on /)).toBeTruthy();
  expect(screen.queryByText(/Your coach|null/)).toBeNull();
  // The guard: another setter (also unnamed) replaced the target meanwhile.
  fireEvent.click(kindBox('protein_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-protein_g_kg_day'));
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1.8' } });
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'Mine' } });
  current = plan({ targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 2, 2.4, { set_by_name: null, target_id: 'newer' }) } });
  const save = form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  await act(async () => { fireEvent.click(save); });
  expect((await screen.findByTestId('coach-changed')).textContent).toMatch(/^Changed by a coach on /);
});

test('a set_by_name of the wrong type means the read is not what the route promises: nothing is shown in part', async () => {
  serve(plan({ targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 1.6, 2.2, { set_by_name: 5 }) } }));
  render(<CoachNutritionTargets athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(COACH_READ_FAILED)).toBeTruthy();
});

test('the five Set target buttons are told apart by their accessible names (the kind is in the name)', async () => {
  serve(plan());
  await show();
  const names = screen.getAllByRole('button', { name: /^Set target/ }).map((button) => button.getAttribute('aria-label'));
  expect(names).toEqual(['Set target: Energy (kcal a day)', 'Set target: Protein (g/kg a day)', 'Set target: Carbohydrate (g/kg a day)', 'Set target: Fat (g/kg a day)', 'Set target: Fluid (ml a day)']);
});

test('the "Saved." confirmation lives at the SECTION level and survives the re-read that remounts the saved row\'s form; a quiet re-read that FAILS after a save keeps the view (the save went through)', async () => {
  serve(plan());
  await show();
  fireEvent.click(kindBox('fat_g_kg_day').getByRole('button', { name: /^Set target/ }));
  const form = within(screen.getByTestId('coach-target-form-fat_g_kg_day'));
  fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1' } });
  fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'r' } });
  const save = form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
  // The re-read after the save FAILS.
  let posted = false;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posted = true; return respond(200, { ok: true }); }
    return posted ? respond(500, {}) : respond(200, current);
  });
  await act(async () => { fireEvent.click(save); });
  expect((await screen.findByTestId('coach-targets-saved')).textContent).toBe('Saved.');
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText(COACH_READ_FAILED)).toBeNull();
  expect(screen.getAllByText('No target set').length).toBeGreaterThan(0);
  expect(screen.getByTestId('coach-targets-saved')).toBeTruthy();
});

describe('the row in force changed since the form was filled (App Overwatch 2026-12-19: re-read just before the POST; nothing is sent; "Changed by <name> on <date>: <value>"; the typing kept; one explicit Save after it goes through)', () => {
  const CHANGED = /^Changed by Coach Lee on /;

  test('a target: another coach set it meanwhile', async () => {
    serve(plan({ targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 1.6, 2.2) } }));
    await show();
    fireEvent.click(kindBox('protein_g_kg_day').getByRole('button', { name: /^Set target/ }));
    const form = within(screen.getByTestId('coach-target-form-protein_g_kg_day'));
    fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1.8' } });
    fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'Mine' } });
    current = plan({ targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 2, 2.4, { set_by_name: 'Coach Lee', target_id: 'newer' }) } });
    const save = () => form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
    await act(async () => { fireEvent.click(save()); });
    const line = await screen.findByTestId('coach-changed');
    expect(line.textContent).toMatch(CHANGED);
    expect(line.textContent).toMatch(/: 2–2\.4 g\/kg a day$/);
    expect(posts).toHaveLength(0);
    expect((form.getByLabelText('Minimum') as HTMLInputElement).value).toBe('1.8');
    expect((form.getByLabelText('Reason (required)') as HTMLTextAreaElement).value).toBe('Mine');
    await act(async () => { fireEvent.click(save()); });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ kind: 'protein_g_kg_day', value_min: 1.8 });
  });

  test('the meal plan: another coach saved or withdrew one meanwhile', async () => {
    serve(plan({ meal_plan: mealRow('m-1', 'Old plan', '2026-02-01', null) }));
    await show();
    const box = within(screen.getByTestId('coach-meal-plan'));
    fireEvent.change(box.getByLabelText('Meal plan'), { target: { value: 'My plan' } });
    current = plan({ meal_plan: { ...mealRow('m-2', 'Their plan', '2026-02-01', null), set_by_name: 'Coach Lee' } });
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save meal plan' })); });
    expect((await screen.findByTestId('coach-changed')).textContent).toMatch(/^Changed by Coach Lee on .*: Their plan$/);
    expect(posts).toHaveLength(0);
    expect((box.getByLabelText('Meal plan') as HTMLTextAreaElement).value).toBe('My plan');
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save meal plan' })); });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ action: 'set_meal_plan', plan_text: 'My plan' });
  });

  test('the sleep target: another coach set it meanwhile', async () => {
    serve(plan());
    await show();
    const box = within(screen.getByTestId('coach-sleep'));
    fireEvent.change(box.getByLabelText('Minimum hours'), { target: { value: '8' } });
    fireEvent.change(box.getByLabelText('Maximum hours'), { target: { value: '9' } });
    fireEvent.change(box.getByLabelText('Reason (required)'), { target: { value: 'Mine' } });
    current = plan({ sleep_target: { ...sleepRow('s-2', 9, 10), set_by_name: 'Coach Lee' } });
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save sleep target' })); });
    expect((await screen.findByTestId('coach-changed')).textContent).toMatch(/^Changed by Coach Lee on .*: /);
    expect(posts).toHaveLength(0);
    expect((box.getByLabelText('Minimum hours') as HTMLInputElement).value).toBe('8');
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save sleep target' })); });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ action: 'set_sleep_target', min_hours: 8, max_hours: 9 });
  });

  test('CLEARED by another coach: a target, the meal plan and the sleep band each say who and when (from the history), never an empty name', async () => {
    serve(plan({
      targets: { ...plan().targets, protein_g_kg_day: target('protein_g_kg_day', 1.6, 2.2) },
      meal_plan: mealRow('m-1', 'Old plan', '2026-02-01', null),
      sleep_target: sleepRow('s-1', 8, 9),
    }));
    await show();
    // The target.
    fireEvent.click(kindBox('protein_g_kg_day').getByRole('button', { name: /^Set target/ }));
    const form = within(screen.getByTestId('coach-target-form-protein_g_kg_day'));
    fireEvent.change(form.getByLabelText('Minimum'), { target: { value: '1.8' } });
    fireEvent.change(form.getByLabelText('Reason (required)'), { target: { value: 'Mine' } });
    // The meal plan and the sleep band.
    const meal = within(screen.getByTestId('coach-meal-plan'));
    fireEvent.change(meal.getByLabelText('Meal plan'), { target: { value: 'My plan' } });
    const sleep = within(screen.getByTestId('coach-sleep'));
    fireEvent.change(sleep.getByLabelText('Minimum hours'), { target: { value: '8' } });
    fireEvent.change(sleep.getByLabelText('Reason (required)'), { target: { value: 'Mine' } });
    current = plan({
      target_history: [target('protein_g_kg_day', null, null, { set_by_name: 'Coach Lee', target_id: 'clr' })],
      meal_plan_history: [{ ...mealRow('m-clr', null, '2026-02-01', null), set_by_name: 'Coach Kim' }],
      sleep_target_history: [{ ...sleepRow('s-clr', null, null), set_by_name: 'Coach Ray' }],
    });
    const save = () => form.getAllByRole('button', { name: 'Set target' }).find((button) => !button.className.includes('ghost')) as HTMLButtonElement;
    await act(async () => { fireEvent.click(save()); });
    expect((await screen.findByTestId('coach-changed')).textContent).toMatch(/^Changed by Coach Lee on Nov 2, 2026: Cleared$/);
    await act(async () => { fireEvent.click(meal.getByRole('button', { name: 'Save meal plan' })); });
    await waitFor(() => expect(within(screen.getByTestId('coach-meal-plan')).getByTestId('coach-changed').textContent).toMatch(/^Changed by Coach Kim on Nov 2, 2026: Withdrawn$/));
    await act(async () => { fireEvent.click(sleep.getByRole('button', { name: 'Save sleep target' })); });
    await waitFor(() => expect(within(screen.getByTestId('coach-sleep')).getByTestId('coach-changed').textContent).toMatch(/^Changed by Coach Ray on Nov 2, 2026: Cleared$/));
    expect(posts).toHaveLength(0);
  });

  test('a row that did NOT change saves at once; a re-read that fails sends nothing and says it could not save', async () => {
    serve(plan());
    await show();
    const box = within(screen.getByTestId('coach-sleep'));
    fireEvent.change(box.getByLabelText('Minimum hours'), { target: { value: '8' } });
    fireEvent.change(box.getByLabelText('Maximum hours'), { target: { value: '9' } });
    fireEvent.change(box.getByLabelText('Reason (required)'), { target: { value: 'r' } });
    fetchMock.mockImplementation(async () => respond(500, {}));
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save sleep target' })); });
    expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
    expect(posts).toHaveLength(0);
    expect(screen.queryByTestId('coach-changed')).toBeNull();
  });
});

test('the meal plan: the current text with its dates and who set it, an ended plan says so, and Save posts the trimmed text with its dates; Withdraw posts null text and keeps the start date', async () => {
  serve(plan({ meal_plan: mealRow('p1', 'Breakfast: oats', '2026-02-01', '2026-02-10'), meal_plan_ended: true }));
  await show();
  expect(screen.getByTestId('coach-meal-plan-text').textContent).toBe('Breakfast: oats');
  expect(screen.getByTestId('coach-meal-plan-ended').textContent).toMatch(/^Ended on /);
  const box = within(screen.getByTestId('coach-meal-plan'));
  fireEvent.change(box.getByLabelText('Meal plan'), { target: { value: '  Breakfast: eggs  ' } });
  await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save meal plan' })); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ action: 'set_meal_plan', plan_text: 'Breakfast: eggs', starts_on: '2026-02-01', ends_on: '2026-02-10', athlete_id: 'ath-1' });
  await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Withdraw meal plan' })); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ action: 'set_meal_plan', plan_text: null, starts_on: '2026-02-01', ends_on: null, athlete_id: 'ath-1' });
});

test('a plan written ahead of time says it has not started; with none, Save needs text and a start date and there is no Withdraw', async () => {
  serve(plan({ meal_plan: mealRow('p2', 'Future', '2999-01-01', null), meal_plan_not_started: true }));
  const view = await show();
  expect(screen.getByTestId('coach-meal-plan-not-started')).toBeTruthy();
  view.unmount();
  serve(plan());
  await show();
  const box = within(screen.getByTestId('coach-meal-plan'));
  expect((box.getByRole('button', { name: 'Save meal plan' }) as HTMLButtonElement).disabled).toBe(true);
  expect(box.queryByRole('button', { name: 'Withdraw meal plan' })).toBeNull();
  fireEvent.change(box.getByLabelText('Meal plan'), { target: { value: 'Plan' } });
  expect((box.getByRole('button', { name: 'Save meal plan' }) as HTMLButtonElement).disabled).toBe(false);
});

test('the sleep target: the band in force with who and why; Save needs both hours and a reason; Clear needs a reason and posts both null', async () => {
  serve(plan({ sleep_target: sleepRow('s1', 8, 10) }));
  await show();
  const box = within(screen.getByTestId('coach-sleep'));
  expect(box.getByTestId('coach-sleep-band').textContent).toBe('8–10 hours a night');
  expect(box.getByText('Reason: Late classes')).toBeTruthy();
  fireEvent.change(box.getByLabelText('Minimum hours'), { target: { value: '9' } });
  expect((box.getByRole('button', { name: 'Save sleep target' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(box.getByLabelText('Reason (required)'), { target: { value: 'Exams' } });
  await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Save sleep target' })); });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ action: 'set_sleep_target', min_hours: 9, max_hours: 10, reason: 'Exams', athlete_id: 'ath-1' });
  fireEvent.change(box.getByLabelText('Reason (required)'), { target: { value: 'No longer needed' } });
  await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Clear sleep target' })); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ action: 'set_sleep_target', min_hours: null, max_hours: null, reason: 'No longer needed', athlete_id: 'ath-1' });
});

test('History opens every row: a target with its range, a cleared one, a withdrawn plan and a sleep band, each with who set it and why', async () => {
  serve(plan({
    target_history: [target('energy_kcal_day', 2200, 2600), target('energy_kcal_day', null, null, { reason: 'Plan ended' })],
    meal_plan_history: [mealRow('p1', null, '2026-02-01', null), mealRow('p0', 'Old plan', '2026-01-01', null)],
    sleep_target_history: [sleepRow('s0', 8, 9)],
  }));
  await show();
  expect(screen.queryByTestId('coach-targets-history')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  const history = within(screen.getByTestId('coach-targets-history'));
  expect(history.getByText('Energy (kcal a day): 2200–2600 kcal a day')).toBeTruthy();
  expect(history.getByText('Energy (kcal a day): Cleared')).toBeTruthy();
  expect(history.getByText('Meal plan: Withdrawn')).toBeTruthy();
  expect(history.getByText('Meal plan: Old plan')).toBeTruthy();
  expect(history.getByText('Sleep target (hours a night): 8–9 hours a night')).toBeTruthy();
  expect(history.getByText('Reason: Plan ended')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide history' }));
  expect(screen.queryByTestId('coach-targets-history')).toBeNull();
});

test('a 403 keeps the sibling sentence and shows NO form; a failed or unreadable read says it is not "no target set", with Try again', async () => {
  fetchMock.mockImplementation(async () => respond(403, {}));
  const denied = render(<CoachNutritionTargets athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(COACH_NO_ACCESS)).toBeTruthy();
  expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  expect(screen.queryByText('No target set')).toBeNull();
  denied.unmount();
  fetchMock.mockImplementation(async () => respond(200, plan({ targets: { energy_kcal_day: { value_min: '2200' } } })));
  render(<CoachNutritionTargets athleteId="ath-1" athleteName="Sam" />);
  expect(await screen.findByText(COACH_READ_FAILED)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try loading the targets again' })).toBeTruthy();
  expect(screen.queryByText('No target set')).toBeNull();
  expect(screen.queryAllByRole('textbox')).toHaveLength(0);
});

test('a different athlete is never shown the previous athlete\'s answer', async () => {
  serve(plan({ targets: { ...plan().targets, energy_kcal_day: target('energy_kcal_day', 2200, 2600) } }));
  const view = await show('ath-1', 'Sam');
  expect(screen.getByTestId('coach-target-range-energy_kcal_day')).toBeTruthy();
  let release: (value: Response) => void = () => undefined;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { release = resolve; }));
  view.rerender(<CoachNutritionTargets athleteId="ath-2" athleteName="Alex" />);
  expect(screen.queryByTestId('coach-target-range-energy_kcal_day')).toBeNull();
  expect(screen.getByText(/Loading the targets/)).toBeTruthy();
  await act(async () => { release(respond(200, plan())); });
  expect(await screen.findByRole('heading', { name: 'Targets and meal plan: Alex' })).toBeTruthy();
  expect(screen.getAllByText('No target set')).toHaveLength(5);
});

test('two taps on a Save in one moment send ONE request', async () => {
  serve(plan());
  await show();
  const box = within(screen.getByTestId('coach-meal-plan'));
  fireEvent.change(box.getByLabelText('Meal plan'), { target: { value: 'Plan' } });
  const save = box.getByRole('button', { name: 'Save meal plan' });
  await act(async () => { fireEvent.click(save); fireEvent.click(save); });
  expect(posts).toHaveLength(1);
});

test('it proposes and calculates nothing: no equation helper, no suggested number, no body-mass or comparison word', async () => {
  serve(plan());
  const view = await show();
  fireEvent.click(kindBox('energy_kcal_day').getByRole('button', { name: /^Set target/ }));
  expect(view.container.textContent).not.toMatch(/equation|suggest|recommend|calculate|body mass|weight class|kg of|bmr|rmr|mifflin|cunningham|athlete logged|above|below|on track/i);
  expect(view.container.querySelectorAll('input[value]:not([value=""]):not([type="date"])')).toHaveLength(0);
});

test('beside each target, for information: energy reads "No published ceiling"; a cited range names its source and the age group, and a minor is never shown the adult number (D16)', async () => {
  const cited = (kind: string) => screen.queryByTestId(`coach-target-cited-${kind}`)?.textContent ?? null;
  serve(plan());
  const adult = await show();
  expect(cited('energy_kcal_day')).toBe('No published ceiling');
  expect(cited('protein_g_kg_day')).toBe('For information, adults: 1.4–2 g/kg a day (ISSN position stand on protein and exercise)');
  // No cited adult range is held for these two outside a weight cut, and none for fluid.
  for (const kind of ['carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day']) expect({ kind, line: cited(kind) }).toEqual({ kind, line: null });
  adult.unmount();
  serve(plan({ athlete_is_minor: true }));
  const minor = await show();
  const AAP = '(AAP clinical report on healthy weight-control practices in young athletes)';
  expect(cited('energy_kcal_day')).toBe('No published ceiling');
  expect(cited('protein_g_kg_day')).toBe(`For information, under 18: 0.85–1.7 g/kg a day ${AAP}`);
  expect(cited('carbohydrate_g_kg_day')).toBe(`For information, under 18: 6–10 g/kg a day ${AAP}`);
  expect(cited('fat_g_kg_day')).toBe(`For information, under 18: 1 g/kg a day ${AAP}`);
  expect(cited('fluid_ml_day')).toBeNull();
  minor.unmount();
  serve(plan({ athlete_is_minor: undefined }));
  await show();
  expect(cited('protein_g_kg_day')).toBeNull();
});
