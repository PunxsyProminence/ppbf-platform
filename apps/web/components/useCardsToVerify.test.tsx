/**
 * @jest-environment jsdom
 */

// R1 C-F7 (App Overwatch's ruling on the "stale until reload" class: re-read when a person comes back, no
// timer). The coach home's "Cards to verify" count was read once. Pinned: it reads on mount; again on a
// return (visibilitychange or focus, one read for the pair); never while hidden, and never on a timer; a
// card verified elsewhere leaves the count; a failed re-read keeps the count shown and a failed first read
// is "error" (never 0); a refusal on a re-read replaces the count with "error"; a malformed body is an error.

import { act, cleanup, render, screen } from '@testing-library/react';

import { useCardsToVerify } from './useCardsToVerify';

const originalFetch = global.fetch;

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}
async function comeBack(event: 'visibilitychange' | 'focus' = 'visibilitychange') {
  await act(async () => {
    jest.advanceTimersByTime(5000);
    if (event === 'focus') window.dispatchEvent(new Event('focus'));
    else document.dispatchEvent(new Event('visibilitychange'));
  });
}

type Answer = { status: number; body: unknown };
let answers: Answer[];
let calls: number;

const cards = (pending: number, verified = 1) => ({
  items: [{ cards: [{ completions: [
    ...Array.from({ length: pending }, () => ({ verification_status: 'pending' })),
    ...Array.from({ length: verified }, () => ({ verification_status: 'verified' })),
  ] }] }],
});

function Probe() {
  const { state, count } = useCardsToVerify();
  return <p data-testid="cards">{state === 'loaded' ? `${count} to verify` : state}</p>;
}
const shown = () => screen.getByTestId('cards').textContent;

beforeEach(() => {
  jest.useFakeTimers();
  setVisibility('visible');
  answers = [];
  calls = 0;
  global.fetch = jest.fn(async () => {
    calls += 1;
    const next = answers.shift() ?? { status: 500, body: {} };
    return { ok: next.status < 400, status: next.status, json: async () => next.body } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  global.fetch = originalFetch;
  setVisibility('visible');
});

async function mount(first: Answer) {
  answers.push(first);
  await act(async () => { render(<Probe />); });
}

it('counts the pending completions on mount, and never as 0 while it is still reading', async () => {
  answers.push({ status: 200, body: cards(3) });
  await act(async () => { render(<Probe />); });
  expect(shown()).toBe('3 to verify');
  expect(calls).toBe(1);
});

it('reads again on a return and shows what another coach changed', async () => {
  await mount({ status: 200, body: cards(3) });
  answers.push({ status: 200, body: cards(1) });
  await comeBack();
  expect(shown()).toBe('1 to verify');
  expect(calls).toBe(2);
});

it('is one read for visibilitychange and focus on one return, and reads nothing on a timer or while hidden', async () => {
  await mount({ status: 200, body: cards(2) });
  answers.push({ status: 200, body: cards(2) });
  await comeBack('visibilitychange');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await act(async () => { jest.advanceTimersByTime(30 * 60_000); });
  expect(calls).toBe(2);
  setVisibility('hidden');
  await comeBack();
  await comeBack('focus');
  expect(calls).toBe(2);
});

it('keeps the count when a re-read fails, and says "error" (never 0) when the first read fails', async () => {
  await mount({ status: 200, body: cards(4) });
  answers.push({ status: 500, body: {} });
  await comeBack();
  expect(shown()).toBe('4 to verify');
  cleanup();
  calls = 0;
  await mount({ status: 500, body: {} });
  expect(shown()).toBe('error');
});

it('replaces the count with "error" when the re-read is refused (sign-in ended or access changed)', async () => {
  await mount({ status: 200, body: cards(4) });
  answers.push({ status: 403, body: { error: 'Forbidden' } });
  await comeBack();
  expect(shown()).toBe('error');
});

it('a body without the list is an error, not "nothing to verify"', async () => {
  await mount({ status: 200, body: { ok: true } });
  expect(shown()).toBe('error');
});
