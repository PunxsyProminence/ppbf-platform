/**
 * @jest-environment jsdom
 */

/*
 * The dose AMOUNT under a saved supplement entry (NUTRI-2 N2-11a, lane S3b; docs/current/NUTRI2_PLAN.md 2.5 and 4.4). Pinned: nothing defaulted (Save stays off until an amount, a
 * unit and "per" are chosen), what is sent (a number, or the typed text for the server's own words), the dose shown as given, THE SERVER'S CHECK LINE SHOWN VERBATIM with nothing
 * added (no tick, no "OK", no word of ours), the two AIS caffeine lines for a Caffeine entry only and for the athlete's age, a dose that cannot be shown whole refused, a refusal's
 * words and its 409 passed up, and one request per double tap.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { DOSE_PER_WORDS, DOSE_UNIT_WORDS, SAVE_LABEL } from '@/src/shared/nutritionLogLines';

import AthleteDoseAmount, { asDose, type Dose } from './AthleteDoseAmount';

const check = (status: string, line: string) => ({ status, line });
const doseRow = (over: Record<string, unknown> = {}) => ({
  dose_id: 'd-1', use_id: 'u-1', amount: 4, unit: 'g', per: 'day', split: false, written_by: 'athlete', written_at: '2026-12-19T15:00:00.000Z', check: check('inside', 'Inside the Long Road range. This compares numbers; it is not advice to take it.'), ...over,
});
const dose = (over: Record<string, unknown> = {}): Dose => asDose(doseRow(over)) as Dose;

const respond = (status: number, body: unknown): Response => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});
const posts = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);

function mount(over: Partial<React.ComponentProps<typeof AthleteDoseAmount>> = {}) {
  const onSaved = jest.fn();
  const onRefused = jest.fn();
  const view = render(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={null} onSaved={onSaved} onRefused={onRefused} {...over} />);
  return { ...view, onSaved, onRefused };
}
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => screen.getByRole('button', { name: SAVE_LABEL }) as HTMLButtonElement;

test('with no dose: only "Add dose amount"; opening shows Amount, Unit, Per and Split dose, all blank/unticked, and Save is OFF until all three are chosen (nothing defaulted)', () => {
  mount();
  expect(screen.queryByTestId('dose-check-line')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Unit') as HTMLSelectElement).value).toBe('');
  expect((screen.getByLabelText('Per') as HTMLSelectElement).value).toBe('');
  expect((screen.getByLabelText('Split dose') as HTMLInputElement).checked).toBe(false);
  expect([...(screen.getByLabelText('Unit') as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(['Choose', ...Object.values(DOSE_UNIT_WORDS)]);
  expect([...(screen.getByLabelText('Per') as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(['Choose', ...Object.values(DOSE_PER_WORDS)]);
  expect(save().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  expect(save().disabled).toBe(true);
  pick('Per', 'day');
  expect(save().disabled).toBe(false);
});

test('Save sends the entry id, the amount as a number, the unit, per and split with the cookie; onSaved gets the dose the server answered, and the form closes', async () => {
  fetchMock.mockImplementation(async () => respond(200, { dose: doseRow({ amount: 3.5, unit: 'mg_per_kg', per: 'dose', split: true, check: check('not_checked', 'No recent weigh-in: ask the coach') }) }));
  const { onSaved } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: ' 3.5 ' } });
  pick('Unit', 'mg_per_kg');
  pick('Per', 'dose');
  fireEvent.click(screen.getByLabelText('Split dose'));
  await act(async () => { fireEvent.click(save()); });
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  expect(posts()[0]).toEqual({ use_id: 'u-1', amount: 3.5, unit: 'mg_per_kg', per: 'dose', split: true });
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'include' });
  expect(onSaved.mock.calls[0][0]).toMatchObject({ amount: 3.5, unit: 'mg_per_kg', per: 'dose', split: true });
  expect(screen.queryByTestId('dose-amount-form')).toBeNull();
});

test('an amount that is not a plain number goes to the server as typed, and the SERVER\'s words are passed up (a 409 is flagged)', async () => {
  fetchMock.mockImplementationOnce(async () => respond(400, { error: 'amount must be a number.' }));
  const { onRefused } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '3,5' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  expect(posts()[0]).toMatchObject({ amount: '3,5' });
  expect(onRefused).toHaveBeenLastCalledWith('amount must be a number.', false);
  expect(screen.getByLabelText('Amount')).toBeTruthy();
  fetchMock.mockImplementationOnce(async () => respond(409, { error: 'This entry was already corrected.' }));
  await act(async () => { fireEvent.click(save()); });
  expect(onRefused).toHaveBeenLastCalledWith('This entry was already corrected.', true);
});

test('a dose is shown as given with the SERVER\'s check line verbatim under "Dose check"; Fix opens the form with what was saved', () => {
  mount({ dose: dose({ amount: 6, unit: 'g', per: 'day', split: true, check: check('outside', 'Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.') }) });
  expect(screen.getByText('Dose amount: 6 g per day, split dose')).toBeTruthy();
  expect(screen.getByText('Dose check')).toBeTruthy();
  expect(screen.getByTestId('dose-check-line').textContent).toBe('Above the Long Road range (3–5 g/day). This compares numbers; ask your coach.');
  fireEvent.click(screen.getByRole('button', { name: 'Fix dose amount' }));
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('6');
  expect((screen.getByLabelText('Unit') as HTMLSelectElement).value).toBe('g');
  expect((screen.getByLabelText('Per') as HTMLSelectElement).value).toBe('day');
  expect((screen.getByLabelText('Split dose') as HTMLInputElement).checked).toBe(true);
});

test.each([
  ['inside', 'Inside the range your coach set. This compares numbers; it is not advice to take it.'],
  ['not_checked', 'No dose range set: ask the coach'],
  ['unavailable', 'The check could not run just now. Your dose is saved. Ask the coach.'],
])('the %s check line is shown exactly as the server wrote it, with no mark, tick or word of ours', (status, line) => {
  const view = mount({ dose: dose({ check: check(status, line) }) });
  expect(screen.getByTestId('dose-check-line').textContent).toBe(line);
  expect(view.container.textContent).not.toMatch(/✓|✔|ok\b|good|safe|green|pass/i);
});

test('the AIS caffeine lines: a Caffeine entry shows the one for the athlete\'s age, with its source; any other entry shows none', () => {
  const adult = mount({ longRoadPick: '  caffeine ', isAdult: true });
  expect(screen.getByTestId('ais-caffeine').textContent).toBe('AIS: no more than 200 mg at any one time and 400 mg a day from all sources.Source: AIS caffeine page');
  adult.unmount();
  const youth = mount({ longRoadPick: 'Caffeine', isAdult: false });
  expect(screen.getByTestId('ais-caffeine').textContent).toBe('AIS: under 18s are advised to keep caffeine below 2.5 mg/kg a day.Source: AIS caffeine page');
  expect(screen.queryByText(/200 mg/)).toBeNull();
  youth.unmount();
  mount({ longRoadPick: 'Creatine monohydrate', isAdult: true });
  expect(screen.queryByTestId('ais-caffeine')).toBeNull();
});

test('a dose amount a COACH wrote says "Corrected by your coach on <date>" above the amount and the check; an athlete\'s own dose never does', () => {
  const coach = mount({ dose: dose({ written_by: 'staff', amount: 6 }) });
  expect(screen.getByTestId('corrected-by-coach').textContent).toMatch(/^Corrected by your coach on \S+/);
  expect(screen.getByText('Dose amount: 6 g per day')).toBeTruthy();
  coach.unmount();
  mount({ dose: dose() });
  expect(screen.queryByTestId('corrected-by-coach')).toBeNull();
});

test('a dose a COACH wrote carries "See what you wrote": it opens the athlete\'s own earlier dose under "What you wrote" (no check on it) and hides again; a coach dose with none, an athlete dose even when a version is sent, and an older server show no button', () => {
  const version = { amount: 3.5, unit: 'g', per: 'day', split: true };
  const coach = mount({ dose: dose({ written_by: 'staff', amount: 6, athlete_version: version }) });
  expect(screen.queryByTestId('what-you-wrote-dose')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what you wrote' }));
  const own = within(screen.getByTestId('what-you-wrote-dose'));
  expect(own.getByText('What you wrote')).toBeTruthy();
  expect(own.getByText('Dose amount: 3.5 g per day, split dose')).toBeTruthy();
  // The old dose is shown as typed and never judged: the only check line on screen is the dose in force's.
  expect(screen.getAllByTestId('dose-check-line')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Hide what you wrote' }));
  expect(screen.queryByTestId('what-you-wrote-dose')).toBeNull();
  coach.unmount();
  for (const over of [{ written_by: 'staff', athlete_version: null }, { written_by: 'staff' }, { written_by: 'athlete', athlete_version: version }]) {
    const view = mount({ dose: dose(over) });
    expect(screen.queryByRole('button', { name: 'See what you wrote' })).toBeNull();
    view.unmount();
  }
});

test('a version that is not a whole dose (an empty object, a missing unit, an unknown per, a text amount, a list) refuses the dose', () => {
  const version = { amount: 3.5, unit: 'g', per: 'day', split: false };
  expect(asDose(doseRow({ written_by: 'staff', athlete_version: version }))).not.toBeNull();
  for (const bad of [{}, { ...version, unit: undefined }, { ...version, per: 'week' }, { ...version, amount: '3.5' }, { ...version, split: 'yes' }, [version]]) {
    expect(asDose(doseRow({ written_by: 'staff', athlete_version: bad }))).toBeNull();
  }
});

test('a dose that cannot be shown whole is refused: no check line, an unknown unit, an unknown per, a non-number amount, no writer', () => {
  expect(asDose(doseRow())).not.toBeNull();
  expect(asDose(doseRow({ check: null }))).toBeNull();
  expect(asDose(doseRow({ check: check('inside', '') }))).toBeNull();
  expect(asDose(doseRow({ check: check('green', 'x') }))).toBeNull();
  expect(asDose(doseRow({ unit: 'ounce' }))).toBeNull();
  expect(asDose(doseRow({ per: 'week' }))).toBeNull();
  expect(asDose(doseRow({ amount: '4' }))).toBeNull();
  expect(asDose(doseRow({ written_by: undefined }))).toBeNull();
  expect(asDose(doseRow({ written_at: 'soon' }))).toBeNull();
  expect(asDose(doseRow({ written_at: undefined }))).toBeNull();
});

test('only OWN keys count as a unit or a per: an inherited name ("constructor", "toString") refuses the dose', () => {
  expect(asDose(doseRow({ unit: 'constructor' }))).toBeNull();
  expect(asDose(doseRow({ unit: 'toString' }))).toBeNull();
  expect(asDose(doseRow({ per: 'toString' }))).toBeNull();
  expect(asDose(doseRow({ per: 'hasOwnProperty' }))).toBeNull();
  expect(asDose(doseRow({ unit: 'mg', per: 'dose' }))).not.toBeNull();
});

test('".5" and "5." are numbers (one parse for every number box); "3,5" still goes as typed text', async () => {
  fetchMock.mockImplementation(async () => respond(200, { dose: doseRow() }));
  mount();
  for (const [typedText, sent] of [['.5', 0.5], ['5.', 5], ['3,5', '3,5']] as const) {
    fetchMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: typedText } });
    pick('Unit', 'g');
    pick('Per', 'day');
    await act(async () => { fireEvent.click(save()); });
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ amount: sent });
  }
});

test('an answer about ANOTHER entry is not shown under this one: it is treated as unreadable (saved, read again)', async () => {
  fetchMock.mockImplementation(async () => respond(200, { dose: doseRow({ use_id: 'u-other' }) }));
  const { onRefused, onSaved } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  expect(onSaved).not.toHaveBeenCalled();
  expect(onRefused).toHaveBeenCalledWith('', true);
});

test('a dose read that finishes BETWEEN the Save click and the 409 reply is not taken as the re-read the 409 asked for: Save stays held until the NEXT finished read (#2902 nit)', async () => {
  let reply: (value: Response) => void = () => undefined;
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { reply = resolve; }));
  const same = dose({ dose_id: 'd-same', amount: 3 });
  const view = render(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={same} readTick={0} onSaved={jest.fn()} onRefused={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /dose amount/i }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  // An unrelated read finishes while the POST is still in flight.
  view.rerender(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={same} readTick={1} onSaved={jest.fn()} onRefused={jest.fn()} />);
  await act(async () => { reply(respond(409, { error: 'This entry changed. Read it again.' })); });
  expect(save().disabled).toBe(true);
  // The re-read the 409 asked for finishes: now Save is back.
  view.rerender(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={same} readTick={2} onSaved={jest.fn()} onRefused={jest.fn()} />);
  expect(save().disabled).toBe(false);
});

test('Save is released when the re-read asked for at the 409 has FINISHED, even if it failed or found the same dose: no winner is shown, the 409 words stay, and Save works again (lane B/A nit on #2893)', async () => {
  fetchMock.mockImplementation(async () => respond(409, { error: 'This entry changed. Read it again.' }));
  const onRefused = jest.fn();
  const same = dose({ dose_id: 'd-same', amount: 3 });
  const view = render(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={same} readTick={0} onSaved={jest.fn()} onRefused={onRefused} />);
  fireEvent.click(screen.getByRole('button', { name: /dose amount/i }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  expect(save().disabled).toBe(true);
  // The re-read finished (the caller bumps the tick) and the dose is the same one (or the read failed): Save is back, nothing claims a winner.
  view.rerender(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={same} readTick={1} onSaved={jest.fn()} onRefused={onRefused} />);
  expect(save().disabled).toBe(false);
  expect(screen.queryByTestId('dose-saved-now')).toBeNull();
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('4');
});

test('after a 409 the SAVED dose is shown ("Saved now:") before the next Save, which waits until it has changed on screen, with the typing kept and a line saying Save replaces it', async () => {
  fetchMock.mockImplementation(async () => respond(409, { error: 'This entry changed. Read it again.' }));
  const onSaved = jest.fn();
  const onRefused = jest.fn();
  const view = render(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={null} onSaved={onSaved} onRefused={onRefused} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  expect(onRefused).toHaveBeenCalledWith('This entry changed. Read it again.', true);
  // Waiting for the winner: Save is off, the typing is kept, nothing says "Saved now" yet.
  expect(save().disabled).toBe(true);
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('4');
  expect(screen.queryByTestId('dose-saved-now')).toBeNull();
  // The caller has read the lists again and the winner (a coach's dose) arrives as the dose in force.
  view.rerender(<AthleteDoseAmount useId="u-1" longRoadPick="Creatine monohydrate" isAdult dose={dose({ dose_id: 'd-winner', amount: 6, written_by: 'staff' })} onSaved={onSaved} onRefused={onRefused} />);
  expect(screen.getByTestId('dose-saved-now').textContent).toBe('Saved now:');
  // The winner and its lead are one live region (a screen reader announces what Save is held for).
  expect(screen.getByTestId('dose-saved-now-block').getAttribute('role')).toBe('status');
  expect(screen.getByText('Dose amount: 6 g per day')).toBeTruthy();
  expect(screen.getByTestId('corrected-by-coach')).toBeTruthy();
  expect(screen.getByText('Save will replace this with what you typed here.')).toBeTruthy();
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('4');
  expect(save().disabled).toBe(false);
});

test('a save the server accepted but whose answer cannot be read closes the form and asks the caller to read again, never "couldn\'t save"', async () => {
  fetchMock.mockImplementation(async () => respond(200, { dose: { dose_id: 'x' } }));
  const { onRefused, onSaved } = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  await act(async () => { fireEvent.click(save()); });
  expect(onSaved).not.toHaveBeenCalled();
  expect(onRefused).toHaveBeenCalledWith('', true);
});

test('two taps on Save in one moment send ONE request', async () => {
  fetchMock.mockImplementation(async () => respond(200, { dose: doseRow() }));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Add dose amount' }));
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4' } });
  pick('Unit', 'g');
  pick('Per', 'day');
  const button = save();
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(posts()).toHaveLength(1);
});
