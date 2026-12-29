/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import AthleteCheckInPanel, { CHECK_IN_YESTERDAY_LINE, type AthleteCheckInDraft } from './AthleteCheckInPanel';
import { LOOK_KEY } from './look/looks';
import { showSleep, skipToAnswers } from '@/src/testing/checkInSteps';
import { MINIMAL_CHECK_IN_KEYS, WELLNESS_SCALES } from '@/src/shared/wellnessScales';

// ARRIVAL-1 PR a (the owner's "Yes, as mocked", 2026-12-15): How I feel
// today asks its four short questions one at a time, each answer a full-width
// button, with Back and Skip; then the answers in the words picked, each with
// Change, then "+ Add more detail" (now holding sleep and body mass too) and
// Save. Nothing is sent until Save, and what is sent is unchanged (the other
// check-in suites keep proving that).
//
// Both looks (issue #3131): the new one draws the same steps on a locker door, with sleep as question 5 of 5.

const SHORT = WELLNESS_SCALES.filter((scale) => MINIMAL_CHECK_IN_KEYS.includes(scale.key));
const [ENERGY, SORENESS, MOOD, STRESS] = SHORT;

describe.each([['old', 4], ['try', 5]] as const)('?look=%s', (look, COUNT) => {
  const isNew = look === 'try';
  function renderPanel(readDraft?: () => AthleteCheckInDraft | null) {
    return render(
      <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={() => undefined} readDraft={readDraft} />,
    );
  }

  const onScreen = () => screen.getAllByRole('group').map((group) => group.querySelector('legend')?.textContent);
  const answer = (question: string, value: number) => screen.getByRole('button', { name: new RegExp(`^${question.replace('?', '\\?')} ${value}: `) });

  beforeEach(() => window.localStorage.setItem(LOOK_KEY, look));
  afterEach(() => {
    window.localStorage.removeItem(LOOK_KEY);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('the short questions are in the order the server keeps them: energy, soreness, mood, stress', () => {
    expect(SHORT.map((scale) => scale.key)).toEqual(['energy', 'soreness', 'mood', 'stress']);
  });

  test('it opens on question 1, alone, with five full-width answers in number and word, and no Save yet', () => {
    renderPanel();
    expect(onScreen()).toEqual([ENERGY.question]);
    expect(screen.getByText(`1 of ${COUNT}`)).toBeInTheDocument();
    const group = screen.getByRole('group', { name: ENERGY.question });
    const answers = within(group).getAllByRole('button');
    expect(answers).toHaveLength(5);
    answers.forEach((button, index) => {
      expect(button).toHaveAccessibleName(`${ENERGY.question} ${index + 1}: ${ENERGY.anchors[index]}`);
      expect(button).toHaveTextContent(`${index + 1}${ENERGY.anchors[index]}`);
      if (!isNew) expect(button).toHaveClass('btn--kiosk', 'w-full');
    });
    // One answer per row on every screen: the five-across grid is not used here.
    expect(answers[0].parentElement?.className).not.toMatch(/sm:grid-cols-5/);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save how I feel' })).toBeNull();
    expect(screen.getByText('Not answered — you can skip this.')).toBeInTheDocument();
  });

  test('an answer opens the next question; Back shows the earlier one with its answer kept', () => {
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 4));
    expect(onScreen()).toEqual([SORENESS.question]);
    expect(screen.getByText(`2 of ${COUNT}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onScreen()).toEqual([ENERGY.question]);
    expect(answer(ENERGY.question, 4)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Not answered — you can skip this.')).toBeNull();
  });

  test('Skip moves on without an answer; after the last question come the answers, in the words picked', () => {
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 2));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    fireEvent.click(answer(MOOD.question, 5));
    skipToAnswers();
    expect(screen.queryAllByRole('group')).toHaveLength(0);
    const list = document.querySelector('[data-check-in-answers]') as HTMLElement;
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('p')?.textContent)).toEqual([
      `${ENERGY.question} 2 · ${ENERGY.anchors[1]}`,
      `${SORENESS.question} Not answered`,
      `${MOOD.question} 5 · ${MOOD.anchors[4]}`,
      `${STRESS.question} Not answered`,
      ...(isNew ? ['How many hours did you sleep? Not answered'] : []),
    ]);
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
  });

  test('Change opens that question; an answer or Skip there goes back to the answers', () => {
    renderPanel();
    skipToAnswers();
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
    skipToAnswers();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'How I feel today' }));
  });

  test('sleep and body mass are behind "+ Add more detail"; (in the new look sleep is a question of its own); the longer questions there keep their grid in the old look', () => {
    renderPanel();
    skipToAnswers();
    expect(screen.queryByLabelText('How many hours did you sleep?')).toBeNull();
    expect(screen.queryByLabelText('Body mass (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+ Add more detail' }));
    expect(screen.queryAllByLabelText('How many hours did you sleep?')).toHaveLength(isNew ? 0 : 1);
    expect(screen.getByLabelText('Body mass (optional)')).toBeInTheDocument();
    const focus = screen.getByRole('group', { name: 'How focused do you feel?' });
    expect(within(focus).getAllByRole('button')[0].parentElement?.className.includes('sm:grid-cols-5')).toBe(!isNew);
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
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
    expect(showSleep().value).toBe('8');
    second.unmount();

    renderPanel(() => draft({}));
    expect(screen.getByText(`1 of ${COUNT}`)).toBeInTheDocument();
  });

  test('answers typed and left past the gym midnight are cleared back to question 1', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-10T17:00:00.000Z') });
    global.fetch = jest.fn() as unknown as typeof fetch;
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 4));
    fireEvent.click(answer(SORENESS.question, 2));
    expect(screen.getByText(`3 of ${COUNT}`)).toBeInTheDocument();
    jest.setSystemTime(new Date('2026-12-11T17:00:00.000Z'));
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
    expect(screen.getByText(`1 of ${COUNT}`)).toBeInTheDocument();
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
    for (let step = 2; step < COUNT; step += 1) fireEvent.click(screen.getByRole('button', { name: 'Skip' }), { detail: 1 });
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
  });

  test('Back from a question opened by Change goes back to the answers, even from question 1', () => {
    renderPanel();
    skipToAnswers();
    fireEvent.click(screen.getByRole('button', { name: `Change: ${ENERGY.question}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `Change: ${STRESS.question}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Save how I feel' })).toBeInTheDocument();
  });

  test('the question carries its place, such as "2 of 4", for a screen reader that lands on it', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(document.activeElement).toHaveAccessibleDescription(`2 of ${COUNT}`);
  });

  test('after a save the form is back on question 1', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({ item: { check_in_id: 'ci-1' }, already_checked_in: false }),
    }) as unknown as Response) as unknown as typeof fetch;
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 3));
    skipToAnswers();
    fireEvent.click(screen.getByRole('button', { name: `Change: ${MOOD.question}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
    expect(screen.getByText(`1 of ${COUNT}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  test('Save pressed after the gym midnight sends nothing and puts focus on question 1', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-10T17:00:00.000Z') });
    global.fetch = jest.fn() as unknown as typeof fetch;
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 4));
    skipToAnswers();
    jest.setSystemTime(new Date('2026-12-11T17:00:00.000Z')); // a hidden page's timers were paused
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
    expect(document.activeElement?.textContent).toBe(ENERGY.question);
  });

  const SLEEP = 'How many hours did you sleep?';
  if (isNew) {
    const sleepButton = (name: string) => screen.getByRole('button', { name });
    test('sleep: blank until pressed or typed, by the half hour, inside 0 to 24, and Skip becomes Next', () => {
      renderPanel();
      fireEvent.click(answer(ENERGY.question, 1));
      for (let step = 0; step < 3; step += 1) fireEvent.click(sleepButton('Skip'));
      expect(onScreen()).toEqual([SLEEP]);
      const box = screen.getByLabelText<HTMLInputElement>(SLEEP);
      expect(box.value).toBe('');
      fireEvent.click(sleepButton('Half an hour less'));
      expect(box.value).toBe('8');
      fireEvent.click(sleepButton('Half an hour less'));
      expect(box.value).toBe('7.5');
      fireEvent.change(box, { target: { value: '4.1' } });
      fireEvent.click(sleepButton('Half an hour less'));
      expect(box.value).toBe('3.6');
      fireEvent.change(box, { target: { value: '3' } });
      fireEvent.click(sleepButton('Half an hour less'));
      expect(box.value).toBe('2.5');
      fireEvent.change(box, { target: { value: '24' } });
      fireEvent.click(sleepButton('Half an hour more'));
      expect(box.value).toBe('24');
      fireEvent.click(sleepButton('Next'));
      expect(screen.getByText('24 hours')).toBeInTheDocument();
      fireEvent.click(sleepButton(`Change: ${SLEEP}`));
      fireEvent.change(screen.getByLabelText(SLEEP), { target: { value: '' } });
      fireEvent.click(sleepButton('Skip'));
      expect(screen.queryByText(/ hours$/)).toBeNull();
    });

    test('the second tap of a double tap on question 4 does not fill in sleep', () => {
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      renderPanel();
      for (let step = 0; step < 3; step += 1) fireEvent.click(sleepButton('Skip'));
      now.mockReturnValue(1_002_000);
      fireEvent.click(answer(STRESS.question, 2), { detail: 1 });
      fireEvent.click(sleepButton('Half an hour more'), { detail: 2 });
      expect(screen.getByLabelText<HTMLInputElement>(SLEEP).value).toBe('');
    });
  }

  test.each([['', undefined], ['7.5', 7.5]])('sleep typed as "%s" is sent as %s', async (typed, sent) => {
    const post = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ item: { check_in_id: 'ci-1' } }) }) as unknown as Response);
    global.fetch = post as unknown as typeof fetch;
    renderPanel();
    fireEvent.change(showSleep(), { target: { value: typed } });
    skipToAnswers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
    const [, init] = post.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(sent === undefined ? {} : { sleep_hours: sent });
  });

  test('a refused save is said, and what was entered stays', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'Sleep must be between 0 and 24.' }) }) as unknown as Response) as unknown as typeof fetch;
    renderPanel();
    fireEvent.click(answer(ENERGY.question, 3));
    skipToAnswers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save how I feel' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Sleep must be between 0 and 24.');
    expect(screen.getByText(`3 · ${ENERGY.anchors[2]}`)).toBeInTheDocument();
  });
});
