/**
 * @jest-environment jsdom
 */

/*
 * The athlete's "Food and supplements" card, part 1: today's food and fluid log (NUTRI-1 PR 9, lane S2a; docs/current/NUTRI1_PLAN.md 4.3). Pinned: the five boxes and the
 * body-mass note in the plan's order with the plan's words, a blank box reads "Not reported" and is never defaulted, a fix saves a NEW row through corrects_intake_id and replaces
 * the shown one in place, the "who can see this" line shows for an athlete not known to be an adult (once above the log, once under the body-mass note) and never for an
 * adult, a refused save shows the server's words and keeps what was typed, a failed first read says so with no form, and nothing here is a number, score or band.
 */

import { formatCalendarDay } from '@/lib/calendarDay';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { gymDayIso } from '@/src/lib/gymTime';
import {
  BODY_MASS_NOTE_LABEL,
  FIX_LABEL,
  FOOD_LOG_HEADING,
  INTAKE_BOX_KEYS,
  INTAKE_BOX_LABELS,
  NOT_REPORTED,
  NUTRITION_CARD_TITLE,
  SAVE_LABEL,
} from '@/src/shared/nutritionLogLines';
import { RECOVERY_SEEN_BY_FOOD_LINE } from '@/src/shared/recoverySeenByLines';

import AthleteNutritionLog from './AthleteNutritionLog';

const TODAY = gymDayIso(new Date()) as string;
const dayBefore = (n: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

type Row = {
  intake_id: string;
  logged_on: string;
  intake_before: string | null;
  intake_during: string | null;
  intake_after: string | null;
  hydration_note: string | null;
  tolerance_note: string | null;
  body_mass_coach_note: string | null;
  supersedes_intake_id?: string | null;
  written_by?: 'athlete' | 'staff';
  written_at?: string;
  athlete_version?: Record<string, string | null> | null;
};
const row = (id: string, loggedOn: string, over: Partial<Row> = {}): Row => ({
  intake_id: id, logged_on: loggedOn, intake_before: null, intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: null,
  written_by: 'athlete', written_at: `${loggedOn}T15:00:00.000Z`, athlete_version: null, ...over,
});

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

/** GET returns `days`; every POST goes to `onPost`. */
function routes(days: Row[], onPost: (body: Record<string, unknown>) => Response | Promise<Response> = () => respond(500, {})) {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return onPost(JSON.parse(String(init.body)));
    return respond(200, { days, more: false });
  });
}

async function ready(ui: React.ReactElement) {
  const view = render(ui);
  await screen.findByTestId('nutrition-log-card');
  return view;
}

/** The words form's Save: the first Save on the card (the numbers under it have their own). */
const wordsSave = () => screen.getAllByRole('button', { name: SAVE_LABEL })[0];
const box = (key: (typeof INTAKE_BOX_KEYS)[number]) => screen.getByLabelText(INTAKE_BOX_LABELS[key]) as HTMLTextAreaElement;

test('the words are the plan\'s: the card, the day\'s log, the five boxes in order, the body-mass note, Save, Not reported and Fix', () => {
  expect(NUTRITION_CARD_TITLE).toBe('Food and supplements');
  expect(FOOD_LOG_HEADING).toBe('Today\'s food and fluid log');
  expect(INTAKE_BOX_KEYS).toEqual(['intake_before', 'intake_during', 'intake_after', 'hydration_note', 'tolerance_note']);
  expect(BODY_MASS_NOTE_LABEL).toBe('Note for the coach about body mass');
  expect([SAVE_LABEL, NOT_REPORTED, FIX_LABEL]).toEqual(['Save', 'Not reported', 'Fix']);
});

test('with nothing saved today: the log shows, the five boxes then the note then Save, all empty (nothing defaulted), and no Fix', async () => {
  routes([]);
  await ready(<AthleteNutritionLog isAdult />);
  expect(screen.getByText(FOOD_LOG_HEADING)).toBeTruthy();
  const labels = screen.getAllByRole('textbox').filter((element) => element.tagName === 'TEXTAREA').map((element) => (element as HTMLTextAreaElement).labels?.[0]?.textContent);
  expect(labels).toEqual([...INTAKE_BOX_KEYS.map((key) => INTAKE_BOX_LABELS[key]), BODY_MASS_NOTE_LABEL]);
  for (const element of screen.getAllByRole('textbox').filter((candidate) => candidate.tagName === 'TEXTAREA')) expect((element as HTMLTextAreaElement).value).toBe('');
  expect(wordsSave()).toBeTruthy();
  expect(screen.queryByRole('button', { name: FIX_LABEL })).toBeNull();
});

test('the "who can see this" line: for an athlete not known to be an adult, once above the log, once directly under the body-mass note and once above the Supplements part; never for an adult', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).includes('/supplements')) return respond(200, { entries: [], more: false });
    if (String(url).includes('/nutrition-information')) return respond(500, {});
    return respond(200, { days: [], more: false });
  });
  const youth = await ready(<AthleteNutritionLog isAdult={false} />);
  await screen.findByTestId('supplements-part');
  const lines = youth.container.querySelectorAll('[data-seen-by-line]');
  expect([...lines].map((line) => line.getAttribute('data-seen-by-line'))).toEqual(['food_log', 'body_mass_note', 'supplements']);
  for (const line of lines) expect(line.textContent).toBe(RECOVERY_SEEN_BY_FOOD_LINE);
  // The words, typed here: no parent screen reads these entries, so none may be promised one.
  expect(youth.container.textContent).toContain('A parent cannot see it in the app yet.');
  expect(youth.container.textContent).not.toContain('a parent linked to your account');
  // The second sits in the same block as the body-mass note's box, right after it.
  const noteBlock = screen.getByLabelText(BODY_MASS_NOTE_LABEL).closest('div') as HTMLElement;
  expect(within(noteBlock).getByText(RECOVERY_SEEN_BY_FOOD_LINE)).toBeTruthy();
  youth.unmount();
  const adult = await ready(<AthleteNutritionLog isAdult />);
  await screen.findByTestId('supplements-part');
  expect(adult.container.querySelectorAll('[data-seen-by-line]')).toHaveLength(0);
});

test('Save sends only the boxes with words (trimmed), no correction id, with the sign-in cookie; the saved day shows the words, "Not reported" for the rest, Saved. and Fix', async () => {
  let sent: Record<string, unknown> | null = null;
  routes([], (body) => {
    sent = body;
    return respond(200, { day: row('i-1', TODAY, { intake_before: 'Oats and a banana', hydration_note: '2 litres' }) });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_before'), { target: { value: '  Oats and a banana  ' } });
  fireEvent.change(box('hydration_note'), { target: { value: '2 litres' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  await waitFor(() => expect(screen.getByRole('button', { name: FIX_LABEL })).toBeTruthy());
  expect(sent).toEqual({ intake_before: 'Oats and a banana', hydration_note: '2 litres' });
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(post?.[1]).toMatchObject({ credentials: 'include' });
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_before}: Oats and a banana`)).toBeTruthy();
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_during}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(screen.getByText(`${BODY_MASS_NOTE_LABEL}: ${NOT_REPORTED}`)).toBeTruthy();
  expect(screen.getByText('Saved.')).toBeTruthy();
  expect(screen.queryAllByRole('textbox').filter((element) => element.tagName === 'TEXTAREA')).toHaveLength(0);
});

test('a refused save shows the server\'s own words and keeps what was typed; a bare failure says it could not save', async () => {
  routes([], () => respond(400, { error: 'Write something in at least one box before saving the day.' }));
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('tolerance_note'), { target: { value: 'Felt heavy' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  expect((await screen.findByRole('alert')).textContent).toBe('Write something in at least one box before saving the day.');
  expect(box('tolerance_note').value).toBe('Felt heavy');
  routes([], () => { throw new Error('offline'); });
  await act(async () => { fireEvent.click(wordsSave()); });
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Couldn\'t save. Try again.'));
  expect(box('tolerance_note').value).toBe('Felt heavy');
});

test('Fix on today\'s day opens the form with what was saved, saves a NEW row through corrects_intake_id, and the new row replaces the shown one; Cancel keeps it as it was', async () => {
  const saved = row('i-1', TODAY, { intake_before: 'Porridge' });
  let sent: Record<string, unknown> | null = null;
  routes([saved], (body) => {
    sent = body;
    return respond(200, { day: row('i-2', TODAY, { intake_before: 'Porridge and eggs', supersedes_intake_id: 'i-1' }) });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.click(screen.getByRole('button', { name: FIX_LABEL }));
  expect(box('intake_before').value).toBe('Porridge');
  // Cancel returns to the saved day, unchanged.
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_before}: Porridge`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: FIX_LABEL }));
  fireEvent.change(box('intake_before'), { target: { value: 'Porridge and eggs' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  await waitFor(() => expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_before}: Porridge and eggs`)).toBeTruthy());
  expect(sent).toEqual({ intake_before: 'Porridge and eggs', corrects_intake_id: 'i-1' });
  expect(screen.queryByText(`${INTAKE_BOX_LABELS.intake_before}: Porridge`)).toBeNull();
});

test('earlier days are a short list by date; opening one shows its words and "Not reported", and Fix on it opens the form under its own date and fixes it in place', async () => {
  const older = row('i-old', dayBefore(2), { intake_after: 'Pasta' });
  const newer = row('i-new', dayBefore(1), { intake_during: 'Water' });
  let sent: Record<string, unknown> | null = null;
  routes([newer, older], (body) => {
    sent = body;
    return respond(200, { day: row('i-old-2', dayBefore(2), { intake_after: 'Pasta and chicken', supersedes_intake_id: 'i-old' }) });
  });
  await ready(<AthleteNutritionLog isAdult />);
  // Nothing today: the form for today shows, and the two earlier days are listed, newest first.
  const buttons = within(screen.getByText('Earlier days').parentElement as HTMLElement).getAllByRole('button');
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[1]);
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_after}: Pasta`)).toBeTruthy();
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_before}: ${NOT_REPORTED}`)).toBeTruthy();
  const fixButtons = screen.getAllByRole('button', { name: FIX_LABEL });
  fireEvent.click(fixButtons[fixButtons.length - 1]);
  const fixing = screen.getByTestId('fix-earlier-day');
  const afterBox = within(fixing).getByLabelText(INTAKE_BOX_LABELS.intake_after) as HTMLTextAreaElement;
  expect(afterBox.value).toBe('Pasta');
  fireEvent.change(afterBox, { target: { value: 'Pasta and chicken' } });
  await act(async () => { fireEvent.click(within(fixing).getByRole('button', { name: SAVE_LABEL })); });
  await waitFor(() => expect(screen.queryByTestId('fix-earlier-day')).toBeNull());
  expect(sent).toEqual({ intake_after: 'Pasta and chicken', corrects_intake_id: 'i-old' });
  // The order of the list is unchanged: the fixed day stays second.
  const after = within(screen.getByText('Earlier days').parentElement as HTMLElement).getAllByRole('button');
  expect(after).toHaveLength(2);
});

test('a first read that fails says so with "Try again" and NO form (no way to save over unseen data); trying again loads it', async () => {
  fetchMock.mockImplementationOnce(async () => respond(500, {}));
  render(<AthleteNutritionLog isAdult />);
  expect(await screen.findByText('Couldn\'t load your food and fluid log.')).toBeTruthy();
  expect(screen.queryAllByRole('textbox').filter((element) => element.tagName === 'TEXTAREA')).toHaveLength(0);
  routes([row('i-1', TODAY, { intake_before: 'Toast' })]);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again: Food and supplements' })); });
  expect(await screen.findByText(`${INTAKE_BOX_LABELS.intake_before}: Toast`)).toBeTruthy();
});

test('a day the screen cannot show honestly (a number where words belong) fails the read rather than showing half a day', async () => {
  fetchMock.mockImplementation(async () => respond(200, { days: [{ intake_id: 'x', logged_on: TODAY, intake_before: 5 }], more: false }));
  render(<AthleteNutritionLog isAdult />);
  expect(await screen.findByText('Couldn\'t load your food and fluid log.')).toBeTruthy();
});

test('a day a COACH wrote says "Corrected by your coach on <date>", and "See what you wrote" opens the athlete\'s own earlier words (hidden again on a second press)', async () => {
  routes([row('c-1', TODAY, {
    intake_before: 'Coach words', body_mass_coach_note: 'Coach note', written_by: 'staff', written_at: `${TODAY}T15:00:00.000Z`,
    athlete_version: { intake_before: 'My words', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: 'My own note' },
  })]);
  await ready(<AthleteNutritionLog isAdult />);
  const line = screen.getByTestId('corrected-by-coach').textContent as string;
  expect(line).toMatch(new RegExp(`^Corrected by your coach on ${formatCalendarDay(TODAY)}`));
  expect(formatCalendarDay(TODAY)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_before}: Coach words`)).toBeTruthy();
  expect(screen.queryByTestId('what-you-wrote')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'See what you wrote' }));
  const own = within(screen.getByTestId('what-you-wrote'));
  expect(own.getByText('What you wrote')).toBeTruthy();
  expect(own.getByText(`${INTAKE_BOX_LABELS.intake_before}: My words`)).toBeTruthy();
  expect(own.getByText(`${BODY_MASS_NOTE_LABEL}: My own note`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide what you wrote' }));
  expect(screen.queryByTestId('what-you-wrote')).toBeNull();
});

test('"See what you wrote" does not stay open on a different day: opening another earlier day shows it closed', async () => {
  const own = { intake_before: 'My words', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: null };
  routes([
    row('s-1', dayBefore(1), { intake_before: 'Coach A', written_by: 'staff', athlete_version: own }),
    row('s-2', dayBefore(2), { intake_before: 'Coach B', written_by: 'staff', athlete_version: own }),
  ]);
  await ready(<AthleteNutritionLog isAdult />);
  const days = () => within(screen.getByText('Earlier days').parentElement as HTMLElement).getAllByRole('button');
  fireEvent.click(days()[0]);
  fireEvent.click(screen.getByRole('button', { name: 'See what you wrote' }));
  expect(screen.getByTestId('what-you-wrote')).toBeTruthy();
  fireEvent.click(days()[1]);
  expect(screen.queryByTestId('what-you-wrote')).toBeNull();
  expect(screen.getByRole('button', { name: 'See what you wrote' })).toBeTruthy();
});

test('a save the server accepted but whose answer cannot be read says Saved and reads again, never "Couldn\'t save"', async () => {
  let gets = 0;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(200, { day: { intake_id: 'i-1' } });
    gets += 1;
    return respond(200, { days: gets === 1 ? [] : [row('i-1', TODAY, { intake_before: 'Toast' })], more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_before'), { target: { value: 'Toast' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  expect(await screen.findByText(`${INTAKE_BOX_LABELS.intake_before}: Toast`)).toBeTruthy();
  expect(screen.queryByText('Couldn\'t save. Try again.')).toBeNull();
});

test('a day whose written time cannot be read is refused, never shown with an empty date', async () => {
  fetchMock.mockImplementation(async () => respond(200, { days: [row('b-1', TODAY, { written_by: 'staff', written_at: 'soon' })], more: false }));
  render(<AthleteNutritionLog isAdult />);
  expect(await screen.findByText('Couldn\'t load your food and fluid log.')).toBeTruthy();
});

test('a coach-written day with nothing of the athlete\'s before it says so but offers no "See what you wrote"; an athlete-written day never says "Corrected"', async () => {
  routes([row('c-1', TODAY, { intake_before: 'Coach first', written_by: 'staff' }), row('a-1', dayBefore(1), { intake_during: 'Mine' })]);
  await ready(<AthleteNutritionLog isAdult />);
  expect(screen.getAllByTestId('corrected-by-coach')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'See what you wrote' })).toBeNull();
  fireEvent.click(within(screen.getByText('Earlier days').parentElement as HTMLElement).getAllByRole('button')[0]);
  expect(screen.getAllByTestId('corrected-by-coach')).toHaveLength(1);
});

test('a day that does not say who wrote it is refused, never shown as the athlete\'s own words', async () => {
  fetchMock.mockImplementation(async () => respond(200, { days: [{ intake_id: 'x', logged_on: TODAY, intake_before: 'Words' }], more: false }));
  render(<AthleteNutritionLog isAdult />);
  expect(await screen.findByText('Couldn\'t load your food and fluid log.')).toBeTruthy();
  expect(screen.queryByText(/Words/)).toBeNull();
});

test('409 on a FIRST row (the day was started on another device): the server\'s words stay on screen, the typed words stay in the form, and the next Save corrects the row that is there now', async () => {
  let current: Row[] = [];
  const posts: Array<Record<string, unknown>> = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (body.corrects_intake_id === undefined) {
        current = [row('other-device', TODAY, { intake_before: 'Toast' })];
        return respond(409, { error: 'This day already has an entry. Reload it and correct it.' });
      }
      return respond(200, { day: row('i-2', TODAY, { intake_before: 'Toast', intake_after: 'Pasta', supersedes_intake_id: 'other-device' }) });
    }
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_after'), { target: { value: 'Pasta' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  expect((await screen.findByRole('alert')).textContent).toBe('This day already has an entry. Reload it and correct it.');
  await waitFor(() => expect(box('intake_after').value).toBe('Pasta'));
  await act(async () => { fireEvent.click(wordsSave()); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ intake_after: 'Pasta', corrects_intake_id: 'other-device' });
  await waitFor(() => expect(screen.getByText(`${INTAKE_BOX_LABELS.intake_after}: Pasta`)).toBeTruthy());
});

test('409 on a FIX of a row since replaced (a coach or another device): the next Save corrects the NEWEST row with the typed words kept, not the old id again', async () => {
  let current: Row[] = [row('i-1', TODAY, { intake_before: 'Porridge' })];
  const posts: Array<Record<string, unknown>> = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (body.corrects_intake_id === 'i-1') {
        current = [row('i-2', TODAY, { intake_before: 'Porridge and honey', supersedes_intake_id: 'i-1' })];
        return respond(409, { error: 'This day was already corrected. Reload it and correct the newest one.' });
      }
      return respond(200, { day: row('i-3', TODAY, { intake_before: 'Porridge and eggs', supersedes_intake_id: 'i-2' }) });
    }
    return respond(200, { days: current, more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.click(screen.getByRole('button', { name: FIX_LABEL }));
  fireEvent.change(box('intake_before'), { target: { value: 'Porridge and eggs' } });
  await act(async () => { fireEvent.click(wordsSave()); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/already corrected/);
  await act(async () => { await Promise.resolve(); });
  expect(box('intake_before').value).toBe('Porridge and eggs');
  await act(async () => { fireEvent.click(wordsSave()); });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ intake_before: 'Porridge and eggs', corrects_intake_id: 'i-2' });
});

test('Cancel after a 409 whose re-read failed: a later read does not pop the form open again, empty', async () => {
  let failReads = false;
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { failReads = true; return respond(409, { error: 'This day was already corrected. Reload it and correct the newest one.' }); }
    return failReads ? respond(500, {}) : respond(200, { days: [row('i-1', TODAY, { intake_before: 'Porridge' })], more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.click(screen.getByRole('button', { name: FIX_LABEL }));
  await act(async () => { fireEvent.click(wordsSave()); });
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  failReads = false;
  // Past the hook's one-second return gap, so the return event starts a real read.
  const realNow = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(realNow + 10_000);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  clock.mockRestore();
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryAllByRole('textbox').filter((element) => element.tagName === 'TEXTAREA')).toHaveLength(0);
  expect(screen.getByRole('button', { name: FIX_LABEL })).toBeTruthy();
});

/** The words form's Save: the FIRST Save on the card (later steps add other Saves below it). */
const firstSave = () => screen.getAllByRole('button', { name: SAVE_LABEL })[0];

test('after a 409 the WINNING day is shown ("Saved now:") with its writer line before the next Save, the typing is kept and Save says it replaces it; Save waits for the winner; a failed re-read does not hold Save', async () => {
  let current: Row[] = [];
  let gets = 0;
  let hold = true;
  let release: (value: Response) => void = () => undefined;
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (String(url).includes('/intake-log') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.corrects_intake_id === undefined) {
        current = [row('coach-day', TODAY, { intake_before: 'Coach words', written_by: 'staff' })];
        return Promise.resolve(respond(409, { error: 'This day already has an entry. Reload it and correct it.' }));
      }
      return Promise.resolve(respond(200, { day: row('i-2', TODAY, { intake_after: 'Pasta', supersedes_intake_id: 'coach-day' }) }));
    }
    if (String(url).includes('/intake-log')) {
      gets += 1;
      if (gets === 1) return Promise.resolve(respond(200, { days: [], more: false }));
      if (hold) return new Promise<Response>((resolve) => { release = resolve; });
      return Promise.resolve(respond(200, { days: current, more: false }));
    }
    return Promise.resolve(respond(200, { entries: [], days: [], doses: [], more: false }));
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_after'), { target: { value: 'Pasta' } });
  await act(async () => { fireEvent.click(firstSave()); });
  await screen.findByRole('alert');
  expect((firstSave() as HTMLButtonElement).disabled).toBe(true);
  hold = false;
  await act(async () => { release(respond(200, { days: current, more: false })); });
  const region = screen.getByTestId('winning-day-region');
  expect(region.getAttribute('role')).toBe('status');
  expect(region.contains(await screen.findByTestId('winning-day'))).toBe(true);
  const winning = within(await screen.findByTestId('winning-day'));
  expect(winning.getByText('Saved now:')).toBeTruthy();
  expect(winning.getByText(`${INTAKE_BOX_LABELS.intake_before}: Coach words`)).toBeTruthy();
  expect(winning.getByTestId('corrected-by-coach')).toBeTruthy();
  expect(winning.getByText('Save will replace this with what you typed here.')).toBeTruthy();
  expect(box('intake_after').value).toBe('Pasta');
  expect((firstSave() as HTMLButtonElement).disabled).toBe(false);
});

test('a re-read after a 409 that FAILS leaves Save usable and shows no winner', async () => {
  let gets = 0;
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/intake-log') && init?.method === 'POST') return respond(409, { error: 'This day already has an entry. Reload it and correct it.' });
    if (String(url).includes('/intake-log')) {
      gets += 1;
      return gets === 1 ? respond(200, { days: [], more: false }) : respond(500, {});
    }
    return respond(200, { entries: [], days: [], doses: [], more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_after'), { target: { value: 'Pasta' } });
  await act(async () => { fireEvent.click(firstSave()); });
  await screen.findByRole('alert');
  await waitFor(() => expect((firstSave() as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByTestId('winning-day')).toBeNull();
});

test('two taps on Save in one moment send ONE request', async () => {
  const posts: unknown[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts.push(init.body); return respond(200, { day: row('i-1', TODAY, { intake_before: 'Toast' }) }); }
    return respond(200, { days: [], more: false });
  });
  await ready(<AthleteNutritionLog isAdult />);
  fireEvent.change(box('intake_before'), { target: { value: 'Toast' } });
  const save = wordsSave();
  await act(async () => { fireEvent.click(save); fireEvent.click(save); });
  expect(posts).toHaveLength(1);
});

test('step 5: the card reads the athlete\'s own plan ONCE and passes it down: the coach\'s target beside today\'s Numbers and, for a youth, the supervision words in the Supplements part', async () => {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return respond(500, {});
    const u = String(url);
    if (u.includes('/nutrition-plan')) {
      return respond(200, {
        targets: { energy_kcal_day: null, protein_g_kg_day: { value_min: 1.6, value_max: 2.2, set_at: 'x' }, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null },
        meal_plan: null, meal_plan_ended: false, meal_plan_not_started: false, sleep_target: null, supervision: { text: 'A coach is on the floor', set_at: 'x' },
      });
    }
    if (u.includes('/intake-amounts')) return respond(200, { days: [], more: false });
    if (u.includes('/supplement-doses')) return respond(200, { doses: [], long_road: null, more: false });
    if (u.includes('/supplements')) return respond(200, { entries: [], more: false });
    return respond(200, { days: [], more: false });
  });
  await ready(<AthleteNutritionLog isAdult={false} />);
  expect((await screen.findByTestId('target-protein_g')).textContent).toBe('Your coach\'s target: 1.6–2.2 g/kg a day');
  expect((await screen.findByTestId('supervision-line')).textContent).toBe('Supervision your coach set: A coach is on the floor');
  const planReads = fetchMock.mock.calls.filter(([url]) => String(url).includes('/nutrition-plan')).length;
  expect(planReads).toBe(1);
});

test('step 5: the card passes the age state down: an adult whose plan is ready before the age is known sees no supervision line at any point', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.includes('/nutrition-plan')) {
      return respond(200, {
        targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null },
        meal_plan: null, meal_plan_ended: false, meal_plan_not_started: false, sleep_target: null, supervision: null,
      });
    }
    if (u.includes('/intake-amounts')) return respond(200, { days: [], more: false });
    if (u.includes('/supplement-doses')) return respond(200, { doses: [], long_road: null, more: false });
    if (u.includes('/supplements')) return respond(200, { entries: [], more: false });
    return respond(200, { days: [], more: false });
  });
  const view = await ready(<AthleteNutritionLog isAdult={false} isAdultKnown={false} />);
  await screen.findByTestId('supplements-part');
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/nutrition-plan'))).toBe(true));
  expect(screen.queryByTestId('supervision-line')).toBeNull();
  view.rerender(<AthleteNutritionLog isAdult isAdultKnown />);
  expect(screen.queryByTestId('supervision-line')).toBeNull();
});

test('the "who can see this" lines wait for the age read like the supervision lines: an adult never sees one while it loads; a minor sees all three once it is known (the F flash, App Overwatch)', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.includes('/nutrition-plan')) {
      return respond(200, {
        targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null },
        meal_plan: null, meal_plan_ended: false, meal_plan_not_started: false, sleep_target: null, supervision: null,
      });
    }
    if (u.includes('/intake-amounts')) return respond(200, { days: [], more: false });
    if (u.includes('/supplement-doses')) return respond(200, { doses: [], long_road: null, more: false });
    if (u.includes('/supplements')) return respond(200, { entries: [], more: false });
    return respond(200, { days: [], more: false });
  });
  const view = await ready(<AthleteNutritionLog isAdult={false} isAdultKnown={false} />);
  await screen.findByTestId('supplements-part');
  expect(view.container.querySelectorAll('[data-seen-by-line]')).toHaveLength(0);
  view.rerender(<AthleteNutritionLog isAdult isAdultKnown />);
  expect(view.container.querySelectorAll('[data-seen-by-line]')).toHaveLength(0);
  view.rerender(<AthleteNutritionLog isAdult={false} isAdultKnown />);
  expect(view.container.querySelectorAll('[data-seen-by-line]')).toHaveLength(3);
});

test('it is words only: a saved day shows its labels and the athlete\'s own text, and no calorie, score, band or colour word', async () => {
  routes([row('i-1', TODAY, { intake_before: 'Rice', tolerance_note: 'Fine' })]);
  const view = await ready(<AthleteNutritionLog isAdult={false} />);
  expect(view.container.textContent).not.toMatch(/calor|kcal|macro|score|band|ready|warning|limit|green|red\b/i);
});
