import { fireEvent, screen, within } from '@testing-library/react';

/*
 * Walks the athlete's How I feel today form (ARRIVAL-1 PR a). Its four short
 * questions come one at a time; after them come the answers, "+ Add more
 * detail" (sleep, body mass, the longer questions, the note) and Save. Tests
 * that are about what is sent, not about the steps, use these to get there.
 */

function stepBox(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-check-in-step]');
}

/** Presses Skip (Next, once sleep is filled in) on each short question left, to the answers with Save. Answers already given stay. */
export function skipToAnswers(): void {
  for (let guard = 0; guard < 10; guard += 1) {
    const box = stepBox();
    if (!box) return;
    fireEvent.click(within(box).getByRole('button', { name: /^(Skip|Next)$/ }));
  }
  throw new Error('the check-in form did not reach its answers');
}

/** Goes to the answers and opens "+ Add more detail" if it is closed. */
export function openMoreDetail(): void {
  skipToAnswers();
  const toggle = screen.queryByRole('button', { name: '+ Add more detail' });
  if (toggle) fireEvent.click(toggle);
}

const SLEEP = 'How many hours did you sleep?';

/** Puts the hours slept on screen, wherever this look keeps it: its own question, or under "+ Add more detail". */
export function showSleep(): HTMLInputElement {
  if (!screen.queryByLabelText(SLEEP)) {
    skipToAnswers();
    const change = screen.queryByRole('button', { name: `Change: ${SLEEP}` });
    if (change) fireEvent.click(change);
    else openMoreDetail();
  }
  return screen.getByLabelText<HTMLInputElement>(SLEEP);
}

/** Types the hours slept, and comes back to the answers with Save. */
export function typeSleep(hours: string): void {
  fireEvent.change(showSleep(), { target: { value: hours } });
  skipToAnswers();
}

/** Puts one short question on screen: Skip forward to it, or Change from the answers. */
export function showShortQuestion(question: string): void {
  for (let guard = 0; guard < 10; guard += 1) {
    const box = stepBox();
    if (box) {
      if (within(box).queryByRole('group', { name: question })) return;
      fireEvent.click(within(box).getByRole('button', { name: /^(Skip|Next)$/ }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: `Change: ${question}` }));
    }
  }
  throw new Error(`the check-in form did not show "${question}"`);
}

/** Answers one short question by its number, wherever the form is. */
export function answerShortQuestion(question: string, value: number): void {
  showShortQuestion(question);
  const box = stepBox() as HTMLElement;
  fireEvent.click(within(box).getByRole('button', { name: new RegExp(`^${escapeRegExp(question)} ${value}: `) }));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
