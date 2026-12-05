'use client';

import { useRef, useState, type KeyboardEvent } from 'react';

/**
 * A four-digit PIN pad for the labelling tablet (PUNCH-1 4b; OD-2026-10-03-001
 * H2/H6). Gym-floor sized: every key is at least var(--tap), 55px.
 *
 * THE PIN IS NEVER SHOWN, KEPT IN STATE OR PUT IN THE PAGE. The digits live in
 * a ref; React state holds only how many there are, which is all the dots
 * show. They are handed to `onSubmit` once and cleared at the same moment,
 * whatever the answer. No key, label or log line carries a digit typed.
 */

export const PIN_LENGTH = 4;

interface LabellerPinPadProps {
  /** Who the PIN is for, read out with the pad. */
  readonly forName: string;
  readonly busy: boolean;
  readonly onSubmit: (pin: string) => void;
}

const KEY = 'btn min-h-[var(--tap)] min-w-[var(--tap)] font-mono disabled:opacity-50';

export default function LabellerPinPad({ forName, busy, onSubmit }: LabellerPinPadProps) {
  const digits = useRef('');
  const [count, setCount] = useState(0);

  function sync() {
    setCount(digits.current.length);
  }
  function press(digit: string) {
    if (busy || digits.current.length >= PIN_LENGTH) return;
    digits.current += digit;
    sync();
  }
  function back() {
    digits.current = digits.current.slice(0, -1);
    sync();
  }
  function clear() {
    digits.current = '';
    sync();
  }
  function submit() {
    if (busy || digits.current.length !== PIN_LENGTH) return;
    const pin = digits.current;
    clear();
    onSubmit(pin);
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      press(event.key);
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      back();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div
      role="group"
      aria-label={`PIN for ${forName}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="mt-[var(--s4)] max-w-xs focus-visible:outline-none focus-visible:shadow-[var(--focus)]"
    >
      <p className="t-body" aria-live="polite" data-testid="pin-dots">
        <span aria-hidden="true" className="font-mono tracking-[0.5em]">
          {'●'.repeat(count)}{'○'.repeat(PIN_LENGTH - count)}
        </span>
        <span className="sr-only">{`${count} of ${PIN_LENGTH} digits entered`}</span>
      </p>
      <div className="mt-[var(--s3)] grid grid-cols-3 gap-[var(--s2)]">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button key={digit} type="button" className={KEY} disabled={busy} onClick={() => press(digit)}>
            {digit}
          </button>
        ))}
        <button type="button" className={KEY} disabled={busy || count === 0} onClick={clear}>
          ✕ Clear
        </button>
        <button type="button" className={KEY} disabled={busy} onClick={() => press('0')}>
          0
        </button>
        <button type="button" className={KEY} disabled={busy || count === 0} onClick={back} aria-label="Delete last digit">
          ⌫ Back
        </button>
      </div>
      <button
        type="button"
        className="btn mt-[var(--s3)] min-h-[var(--tap)] w-full disabled:opacity-50"
        disabled={busy || count !== PIN_LENGTH}
        onClick={submit}
      >
        {busy ? 'Checking…' : `✓ Switch to ${forName}`}
      </button>
    </div>
  );
}
