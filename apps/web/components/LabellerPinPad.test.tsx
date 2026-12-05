/**
 * @jest-environment jsdom
 */

// The labelling tablet's PIN pad (PUNCH-1 4b). What this pins: a typed digit
// never appears in the page, the PIN is handed over once and cleared at the
// same moment, nothing is sent before four digits, and a PIN left half typed
// is cleared (idle, hidden, page left) so the next person cannot finish it.

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import LabellerPinPad, { PIN_IDLE_CLEAR_MS } from './LabellerPinPad';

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
  fireEvent.click(screen.getByRole('button', { name: 'Back: delete last digit' }));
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

test("the Back key's spoken name starts with the word on it", () => {
  pad();
  expect(screen.getByRole('button', { name: /^Back\b/ })).toHaveTextContent('⌫ Back');
});

describe('a PIN left half typed is cleared', () => {
  afterEach(() => jest.useRealTimers());

  test('after a pause with no key, and only after a pause', () => {
    jest.useFakeTimers();
    const { onSubmit } = pad();
    press('7', '3');
    act(() => {
      jest.advanceTimersByTime(PIN_IDLE_CLEAR_MS - 1_000);
    });
    press('9');
    act(() => {
      jest.advanceTimersByTime(PIN_IDLE_CLEAR_MS - 1_000);
    });
    // Each key restarts the wait: three digits are still in.
    expect(dots()).toContain('●●●○');
    act(() => {
      jest.advanceTimersByTime(1_000);
    });
    expect(dots()).toContain('○○○○');
    press('1');
    fireEvent.click(screen.getByRole('button', { name: /Switch to/ }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test('when the tab is hidden or the tablet sleeps', () => {
    pad();
    press('7', '3', '9');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    expect(dots()).toContain('○○○○');
  });

  test('when the page is left', () => {
    pad();
    press('7', '3');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(dots()).toContain('○○○○');
  });
});
