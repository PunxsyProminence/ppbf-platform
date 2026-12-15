/**
 * @jest-environment jsdom
 */
// The open levels and drill reads a list of cards holds (lane RH-1). A read
// that does not answer in 15 seconds counts as failed (Overwatch change 3 on
// #2798), and only a card's newest read may paint.
import { act, renderHook } from '@testing-library/react';

import type { OpenedInstruction } from './drillInstructionRead';
import { DRILL_READ_DEADLINE_MS, useDrillLevelState } from './useDrillLevelState';

const OPENED: OpenedInstruction = { state: 'available', view: null, assignedBy: 'Coach', operationalLifecycle: null, athleteAccess: null };

afterEach(() => {
  jest.useRealTimers();
});

test('a read that does not answer in 15 seconds is failed, and its signal is aborted', () => {
  jest.useFakeTimers();
  const signals: AbortSignal[] = [];
  const readDrill = jest.fn((_key: string, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<OpenedInstruction>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  });
  const { result } = renderHook(() => useDrillLevelState(readDrill, () => ({})));
  act(() => result.current.startRead('as-1'));
  expect(result.current.readOf('as-1')).toEqual({ status: 'loading' });
  act(() => {
    jest.advanceTimersByTime(DRILL_READ_DEADLINE_MS - 1);
  });
  expect(result.current.readOf('as-1')).toEqual({ status: 'loading' });
  return act(async () => {
    jest.advanceTimersByTime(1);
    await Promise.resolve();
    await Promise.resolve();
  }).then(() => {
    expect(DRILL_READ_DEADLINE_MS).toBe(15_000);
    expect(signals[0].aborted).toBe(true);
    expect(result.current.readOf('as-1')).toEqual({ status: 'failed' });
  });
});

test('only the newest read of a card paints; a superseded one says nothing', async () => {
  const answers: Array<(value: OpenedInstruction) => void> = [];
  const readDrill = jest.fn(() => new Promise<OpenedInstruction>((resolve) => answers.push(resolve)));
  const { result } = renderHook(() => useDrillLevelState(readDrill, () => ({})));
  act(() => result.current.startRead('as-1'));
  act(() => result.current.startRead('as-1'));
  await act(async () => {
    answers[1]({ ...OPENED, state: 'no_drill' });
    await Promise.resolve();
  });
  expect(result.current.readOf('as-1')).toEqual({ status: 'ready', view: null });
  // The superseded read answers late with a drill: it must not paint over the newest.
  const stale = { ...OPENED, view: { id: 'stale' } as unknown as OpenedInstruction['view'] };
  await act(async () => {
    answers[0](stale);
    await Promise.resolve();
  });
  expect(result.current.readOf('as-1')).toEqual({ status: 'ready', view: null });
  expect(readDrill).toHaveBeenCalledTimes(2);
});

test('levels start from what was kept, close below 2, and every change is handed back', () => {
  const changes: Array<Record<string, number>> = [];
  const keep = (depths: Record<string, number>) => changes.push(depths);
  const { result } = renderHook(() => useDrillLevelState(jest.fn(), () => ({ 'as-1': 3 }), keep));
  expect(result.current.depthOf('as-1')).toBe(3);
  expect(result.current.depthOf('as-2')).toBe(0);
  act(() => result.current.setDepth('as-2', 2));
  act(() => result.current.setDepth('as-1', 1));
  expect(result.current.depthOf('as-1')).toBe(0);
  expect(changes.at(-1)).toEqual({ 'as-2': 2 });
});

test('unmounting aborts a read in flight', () => {
  let seen: AbortSignal | null = null;
  const readDrill = jest.fn((_key: string, signal: AbortSignal) => {
    seen = signal;
    return new Promise<OpenedInstruction>(() => {});
  });
  const { result, unmount } = renderHook(() => useDrillLevelState(readDrill, () => ({})));
  act(() => result.current.startRead('as-1'));
  unmount();
  expect((seen as AbortSignal | null)?.aborted).toBe(true);
});
