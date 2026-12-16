/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import AthleteCheckInPanel, { CHECK_IN_YESTERDAY_LINE, type AthleteCheckInDraft } from './AthleteCheckInPanel';
import { MINIMAL_CHECK_IN_KEYS, WELLNESS_SCALES } from '@/src/shared/wellnessScales';

// ARRIVAL-1 PR a (the owner's "Yes, as mocked", 2026-12-15): How I feel
// today asks its four short questions one at a time, each answer a full-width
// button, with Back and Skip; then the answers in the words picked, each with
// Change, then "+ Add more detail" (now holding sleep and body mass too) and
// Save. Nothing is sent until Save, and what is sent is unchanged (the other
// check-in suites keep proving that).

const SHORT = WELLNESS_SCALES.filter((scale) => MINIMAL_CHECK_IN_KEYS.includes(scale.key));
const [ENERGY, SORENESS, MOOD, STRESS] = SHORT;

function renderPanel(readDraft?: () => AthleteCheckInDraft | null) {
  return render(
    <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} readDraft={readDraft} />,
  );
}

const onScreen = () => screen.getAllByRole('group').map((group) => group.querySelector('legend')?.textContent);
const answer = (question: string, value: number) => screen.getByRole('button', { name: new RegExp(`^${question.replace('?', '\\?')} ${value}: `) });

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('the short questions are in the order the server keeps them: energy, soreness, mood, stress', () => {
  expect(SHORT.map((scale) => scale.key)).toEqual(['energy', 'soreness', 'mood', 'stress']);
});

test('it opens on question 1 of 4, alone, with five full-width answers in number and word, and no Save yet', () => {
  renderPanel();
  expect(onScreen()).toEqual([ENERGY.question]);
  expect(screen.getByText('1 of 4')).toBeInTheDocument();
  const group = screen.getByRole('group', { name: ENERGY.question });
  const answers = within(group).getAllByRole('button');
  expect(answers).toHaveLength(5);
  answers.forEach((button, index) => {
    expect(button).toHaveAccessibleName(`${ENERGY.question} ${index + 1}: ${ENERGY.anchors[index]}`);
    expect(button).toHaveTextContent(`${index + 1}${ENERGY.anchors[index]}`);
    expect(button).toHaveClass('btn--kiosk', 'w-full');
  });
  // One answer per row on every screen: the five-across grid is not used here.
  expect(answers[0].parentElement?.className).not.toMatch(/sm:grid-cols-5/);
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Skip' })).toHaveClass('btn--kiosk');
  expect(screen.queryByRole('button', { name: 'Save how I feel' })).toBeNull();
  expect(screen.getByText('Not answered — you can skip this.')).toBeInTheDocument();
});

test('an answer opens the next question; Back shows the earlier one with its answer kept', () => {
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 4));
  expect(onScreen()).toEqual([SORENESS.question]);
  expect(screen.getByText('2 of 4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(onScreen()).toEqual([ENERGY.question]);
  expect(answer(ENERGY.question, 4)).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Not answered — you can skip this.')).toBeNull();
});

test('Skip moves on without an answer; after question 4 come the answers, in the words picked', () => {
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 2));
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  fireEvent.click(answer(MOOD.question, 5));
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(screen.queryAllByRole('group')).toHaveLength(0);
  const list = document.querySelector('[data-check-in-answers]') as HTMLElement;
  const rows = within(list).getAllByRole('listitem');
  expect(rows.map((row) => row.querySelector('p')?.textContent)).toEqual([
    `${ENERGY.question} 2 · ${ENERGY.anchors[1]}`,
    `${SORENESS.question} Not answered`,
    `${MOOD.question} 5 · ${MOOD.anchors[4]}`,
    `${STRESS.question} Not answered`,
  ]);
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
});

test('Change opens that question; an answer or Skip there goes back to the answers', () => {
  renderPanel();
  for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  fireEvent.click(screen.getByRole('button', { name: `Change: ${SORENESS.question}` }));
  expect(onScreen()).toEqual([SORENESS.question]);
  fireEvent.click(answer(SORENESS.question, 3));
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
  expect(screen.getByText(`3 · ${SORENESS.anchors[2]}`)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: `Change: ${MOOD.question}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
});

test('focus follows the move: the new question, then the heading at the answers; not on the first draw', () => {
  renderPanel();
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(answer(ENERGY.question, 1));
  expect(document.activeElement?.textContent).toBe(SORENESS.question);
  expect(document.activeElement?.tagName).toBe('LEGEND');
  for (let step = 0; step < 3; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'How I feel today' }));
});

test('sleep and body mass are behind "+ Add more detail"; the longer questions there keep their grid', () => {
  renderPanel();
  for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(screen.queryByLabelText('How many hours did you sleep?')).toBeNull();
  expect(screen.queryByLabelText('Body mass (optional)')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '+ Add more detail' }));
  expect(screen.getByLabelText('How many hours did you sleep?')).toBeInTheDocument();
  expect(screen.getByLabelText('Body mass (optional)')).toBeInTheDocument();
  const focus = screen.getByRole('group', { name: 'How focused do you feel?' });
  expect(within(focus).getAllByRole('button')[0].parentElement?.className).toMatch(/sm:grid-cols-5/);
});

test('a form that comes back with something typed opens on the answers; an empty one on question 1', () => {
  const draft = (over: Partial<AthleteCheckInDraft>): AthleteCheckInDraft => ({
    answers: {}, sleepHours: '', bodyMass: '', bodyMassUnit: 'lb', note: '', showExtended: false, ...over,
  });
  const { unmount } = renderPanel(() => draft({ answers: { stress: 2 } }));
  expect(screen.getByText(`2 · ${STRESS.anchors[1]}`)).toBeInTheDocument();
  expect(screen.queryAllByRole('group')).toHaveLength(0);
  unmount();

  const second = renderPanel(() => draft({ sleepHours: '8', showExtended: true }));
  expect((screen.getByLabelText('How many hours did you sleep?') as HTMLInputElement).value).toBe('8');
  second.unmount();

  renderPanel(() => draft({}));
  expect(screen.getByText('1 of 4')).toBeInTheDocument();
});

test('answers typed and left past the gym midnight are cleared back to question 1', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-10T17:00:00.000Z') });
  global.fetch = jest.fn() as unknown as typeof fetch;
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 4));
  fireEvent.click(answer(SORENESS.question, 2));
  expect(screen.getByText('3 of 4')).toBeInTheDocument();
  jest.setSystemTime(new Date('2026-12-11T17:00:00.000Z'));
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
  expect(screen.getByText('1 of 4')).toBeInTheDocument();
  expect(answer(ENERGY.question, 4)).toHaveAttribute('aria-pressed', 'false');
  expect(global.fetch).not.toHaveBeenCalled();
});

test('the second tap of a quick double tap does not answer the next question', () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 4), { detail: 1 });
  expect(onScreen()).toEqual([SORENESS.question]);
  // Same place, a moment later: the finger's second tap.
  fireEvent.click(answer(SORENESS.question, 4), { detail: 2 });
  fireEvent.click(answer(SORENESS.question, 3), { detail: 1 });
  expect(onScreen()).toEqual([SORENESS.question]);
  expect(answer(SORENESS.question, 4)).toHaveAttribute('aria-pressed', 'false');
  // A tap after the question has settled counts.
  now.mockReturnValue(1_000_500);
  fireEvent.click(answer(SORENESS.question, 4), { detail: 1 });
  expect(onScreen()).toEqual([MOOD.question]);
  // Skip is not held: a quick run of Skips is how an athlete gets to Save.
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }), { detail: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }), { detail: 1 });
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
});

test('Back from a question opened by Change goes back to the answers, even from question 1', () => {
  renderPanel();
  for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  fireEvent.click(screen.getByRole('button', { name: `Change: ${ENERGY.question}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: `Change: ${STRESS.question}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
});

test('the question carries its place, "2 of 4", for a screen reader that lands on it', () => {
  renderPanel();
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(document.activeElement).toHaveAccessibleDescription('2 of 4');
});

test('after a save the form is back on question 1', async () => {
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({ item: { check_in_id: 'ci-1' }, already_checked_in: false }),
  }) as unknown as Response) as unknown as typeof fetch;
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 3));
  for (let step = 0; step < 3; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  fireEvent.click(screen.getByRole('button', { name: `Change: ${MOOD.question}` }));
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
  expect(screen.getByText('1 of 4')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
});

test('Save pressed after the gym midnight sends nothing and puts focus on question 1', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-10T17:00:00.000Z') });
  global.fetch = jest.fn() as unknown as typeof fetch;
  renderPanel();
  fireEvent.click(answer(ENERGY.question, 4));
  for (let step = 0; step < 3; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  jest.setSystemTime(new Date('2026-12-11T17:00:00.000Z')); // a hidden page's timers were paused
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
  expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
  expect(document.activeElement?.textContent).toBe(ENERGY.question);
});
