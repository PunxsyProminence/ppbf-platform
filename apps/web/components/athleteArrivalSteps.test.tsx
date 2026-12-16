/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import AthleteArrivalSteps from './AthleteArrivalSteps';

/* The arrival steps strip (ARRIVAL-1 PR c; owner, 2026-12-15, "Yes, as
   mocked"): three steps in door order, a finished one saying "✓ Done". The
   workspace's own cases (athleteWorkspace.test.tsx, "the arrival steps") pin
   where it is drawn and which reads mark it. */

const NONE = { here: false, feel: false, training: false };

function steps(): HTMLElement[] {
  return within(screen.getByRole('list', { name: 'Arrival steps' })).getAllByRole('listitem');
}

test("three steps in door order: I'm here, How I feel, Training", () => {
  render(<AthleteArrivalSteps done={NONE} />);
  expect(steps().map((step) => step.textContent)).toEqual(["I'm here", 'How I feel', 'Training']);
});

test('a finished step says "Done" with a tick, and only that step', () => {
  render(<AthleteArrivalSteps done={{ here: true, feel: false, training: true }} />);
  const [here, feel, training] = steps();
  expect(here.textContent).toBe("I'm here✓ Done");
  expect(feel.textContent).toBe('How I feel');
  expect(training.textContent).toBe('Training✓ Done');
  // The tick is decoration; the word carries the state (Law 3).
  expect(within(here).getByText('✓', { exact: false }).getAttribute('aria-hidden')).toBe('true');
});

test('a finished step is underlined in brass, never in the safety ladder\'s green', () => {
  render(<AthleteArrivalSteps done={{ here: true, feel: false, training: false }} />);
  const [here, feel] = steps();
  expect(here.style.borderColor).toBe('var(--brass-400)');
  expect(feel.style.borderColor).toBe('var(--hide-600)');
  for (const step of steps()) expect(step.getAttribute('style')).not.toMatch(/cleared/);
});

test('it brings its own dark ground: My Corner\'s canvas is light, and bone type straight on it does not read', () => {
  render(<AthleteArrivalSteps done={NONE} />);
  expect(screen.getByRole('list', { name: 'Arrival steps' }).className).toMatch(/\bmat-leather\b/);
});

test('it is a progress strip, not buttons: nothing in it can be pressed', () => {
  const { container } = render(<AthleteArrivalSteps done={{ here: true, feel: true, training: true }} />);
  expect(container.querySelectorAll('button, a, [role="button"], [tabindex]')).toHaveLength(0);
});

test('every step is set at the kiosk type size (Law 5)', () => {
  render(<AthleteArrivalSteps done={NONE} />);
  for (const step of steps()) expect(step.style.fontSize).toBe('var(--t-md)');
});
