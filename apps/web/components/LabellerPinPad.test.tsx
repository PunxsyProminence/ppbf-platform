/**
 * @jest-environment jsdom
 */

// The labelling tablet's PIN pad (PUNCH-1 4b). What this pins: a typed digit
// never appears in the page, the PIN is handed over once and cleared at the
// same moment, and nothing is sent before four digits.

import '@testing-library/jest-dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import LabellerPinPad from './LabellerPinPad';

afterEach(cleanup);

function pad(onSubmit = jest.fn(), busy = false) {
  const view = render(<LabellerPinPad forName="Coach Other" busy={busy} onSubmit={onSubmit} />);
  return { onSubmit, view };
}

function press(...keys: string[]) {
  for (const key of keys) fireEvent.click(screen.getByRole('button', { name: key }));
}

function dots(): string {
  return screen.getByTestId('pin-dots').textContent ?? '';
}

test('shows how many digits are in, never which', () => {
  const { view } = pad();
  press('7', '3', '9');
  expect(dots()).toContain('●●●○');
  expect(dots()).toContain('3 of 4 digits entered');
  // The page holds no trace of 7, 3 or 9 beyond the keys themselves.
  const text = view.container.textContent ?? '';
  expect(text).not.toMatch(/739|7\s*3\s*9/);
  expect(view.container.querySelectorAll('input')).toHaveLength(0);
});

test('hands over the four digits once, then clears', () => {
  const { onSubmit } = pad();
  const switchButton = screen.getByRole('button', { name: /Switch to Coach Other/ });
  expect(switchButton).toBeDisabled();
  press('4', '8', '2', '1');
  expect(switchButton).toBeEnabled();
  fireEvent.click(switchButton);
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith('4821');
  expect(dots()).toContain('○○○○');
  fireEvent.click(switchButton);
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

test('takes no fifth digit', () => {
  const { onSubmit } = pad();
  press('1', '2', '3', '4', '5');
  fireEvent.click(screen.getByRole('button', { name: /Switch to/ }));
  expect(onSubmit).toHaveBeenCalledWith('1234');
});

test('back and clear take digits away', () => {
  const { onSubmit } = pad();
  press('1', '2', '3');
  fireEvent.click(screen.getByRole('button', { name: 'Delete last digit' }));
  expect(dots()).toContain('●●○○');
  press('9', '9');
  fireEvent.click(screen.getByRole('button', { name: /Switch to/ }));
  expect(onSubmit).toHaveBeenCalledWith('1299');
  press('5', '5');
  fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
  expect(dots()).toContain('○○○○');
});

test('a keyboard works the same way', () => {
  const { onSubmit } = pad();
  const group = screen.getByRole('group', { name: 'PIN for Coach Other' });
  for (const key of ['5', 'x', '0', '6', 'Backspace', '7', '2']) fireEvent.keyDown(group, { key });
  fireEvent.keyDown(group, { key: 'Enter' });
  expect(onSubmit).toHaveBeenCalledWith('5072');
});

test('while busy, nothing is taken or sent', () => {
  const { onSubmit } = pad(jest.fn(), true);
  for (const key of ['1', '2', '3', '4']) {
    expect(screen.getByRole('button', { name: key })).toBeDisabled();
  }
  const group = screen.getByRole('group', { name: 'PIN for Coach Other' });
  for (const key of ['1', '2', '3', '4', 'Enter']) fireEvent.keyDown(group, { key });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /Checking/ })).toBeDisabled();
});

test('every key is at least the tap floor', () => {
  pad();
  for (const button of screen.getAllByRole('button')) {
    expect(button.className).toMatch(/min-h-\[var\(--tap\)\]/);
  }
});
