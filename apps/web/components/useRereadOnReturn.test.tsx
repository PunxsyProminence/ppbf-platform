/**
 * @jest-environment jsdom
 */

// REREAD-1: the shared hook that re-reads an open panel when the screen comes
// back into view. Pinned here: it reads on mount; again on visibilitychange to
// visible and on focus (one read for the pair); never while the document is
// hidden, timer included; a late answer for a different subject is dropped;
// unmount stops everything.

import { useCallback, useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import { useRereadOnReturn } from './useRereadOnReturn';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

async function tick(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function comeBack(event: 'visibilitychange' | 'focus' = 'visibilitychange') {
  await act(async () => {
    if (event === 'focus') window.dispatchEvent(new Event('focus'));
    else document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Each read is held until the test answers it, so answers can arrive out of order. */
interface Pending {
  readonly subject: string;
  readonly signal: AbortSignal;
  answer: (value: string) => void;
}
let pending: Pending[] = [];

function Probe({ subject, everyMs }: { readonly subject: string; readonly everyMs?: number }) {
  const [shown, setShown] = useState('nothing yet');
  const read = useCallback(async (signal: AbortSignal) => {
    const value = await new Promise<string>((resolve) => {
      pending.push({ subject, signal, answer: resolve });
    });
    // The panels' own rule: never set state for a read that was superseded.
    if (signal.aborted) return;
    setShown(`${subject}: ${value}`);
  }, [subject]);
  useRereadOnReturn(read, { everyMs });
  return <p data-testid="shown">{shown}</p>;
}

async function answerLatest(value: string) {
  await act(async () => {
    pending[pending.length - 1].answer(value);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  pending = [];
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  setVisibility('visible');
});

test('reads once on mount', async () => {
  await act(async () => {
    render(<Probe subject="a" />);
  });
  expect(pending).toHaveLength(1);
  await answerLatest('first');
  expect(screen.getByTestId('shown').textContent).toBe('a: first');
});

test('coming back into view re-reads and the new answer replaces the old', async () => {
  await act(async () => {
    render(<Probe subject="a" />);
  });
  await answerLatest('first');
  await tick(5000);
  await comeBack();
  expect(pending).toHaveLength(2);
  await answerLatest('second');
  expect(screen.getByTestId('shown').textContent).toBe('a: second');
});

test('focus re-reads too, but visibility plus focus together are one read', async () => {
  await act(async () => {
    render(<Probe subject="a" />);
  });
  await answerLatest('first');
  await tick(5000);
  await comeBack('visibilitychange');
  await comeBack('focus');
  expect(pending).toHaveLength(2);
  await tick(5000);
  await comeBack('focus');
  expect(pending).toHaveLength(3);
});

test('a hidden document reads nothing, on a return event or on the timer', async () => {
  await act(async () => {
    render(<Probe subject="a" everyMs={30000} />);
  });
  await answerLatest('first');
  setVisibility('hidden');
  await tick(5000);
  await comeBack('visibilitychange');
  await comeBack('focus');
  await tick(120000);
  expect(pending).toHaveLength(1);
  // Back in view: the next return event reads again.
  setVisibility('visible');
  await comeBack('visibilitychange');
  expect(pending).toHaveLength(2);
});

test('the timer, when asked for, reads while the document is visible', async () => {
  await act(async () => {
    render(<Probe subject="a" everyMs={30000} />);
  });
  await answerLatest('first');
  await tick(30000);
  expect(pending).toHaveLength(2);
  await tick(30000);
  expect(pending).toHaveLength(3);
});

test('no timer runs unless one was asked for', async () => {
  await act(async () => {
    render(<Probe subject="a" />);
  });
  await tick(600000);
  expect(pending).toHaveLength(1);
});

test('a late answer for the previous subject is dropped, not shown', async () => {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(<Probe subject="athlete-a" />);
  });
  const first = pending[0];
  expect(first.signal.aborted).toBe(false);
  // The screen now shows someone else: a new read, and the old one is aborted.
  await act(async () => {
    view!.rerender(<Probe subject="athlete-b" />);
  });
  expect(first.signal.aborted).toBe(true);
  await answerLatest('their record');
  expect(screen.getByTestId('shown').textContent).toBe('athlete-b: their record');
  // The first person's slow answer lands last and must not replace it.
  await act(async () => {
    first.answer('the other record');
  });
  expect(screen.getByTestId('shown').textContent).toBe('athlete-b: their record');
});

test('an answer to an older read cannot land after a newer read started', async () => {
  await act(async () => {
    render(<Probe subject="a" />);
  });
  const older = pending[0];
  await tick(5000);
  await comeBack();
  await answerLatest('newer');
  await act(async () => {
    older.answer('older');
  });
  expect(screen.getByTestId('shown').textContent).toBe('a: newer');
});

test('unmounting aborts the read in flight and removes the listeners and the timer', async () => {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(<Probe subject="a" everyMs={30000} />);
  });
  const inFlight = pending[0];
  view!.unmount();
  expect(inFlight.signal.aborted).toBe(true);
  await tick(120000);
  await comeBack('visibilitychange');
  await comeBack('focus');
  expect(pending).toHaveLength(1);
});

describe('REREAD-3 catch-up read for a quick return', () => {
  test('REREAD-3 a return 400 ms after a mount read reads once more when the gap ends', async () => {
    await act(async () => {
      render(<Probe subject="a" />);
    });
    await answerLatest('first');
    await tick(400);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(1);
    await tick(599);
    expect(pending).toHaveLength(1);
    await tick(2);
    expect(pending).toHaveLength(2);
    // A second early return while one is waiting adds nothing.
    await answerLatest('second');
    expect(screen.getByTestId('shown').textContent).toBe('a: second');
  });

  test('REREAD-3 visibility plus focus after a real return are still one read, no catch-up', async () => {
    await act(async () => {
      render(<Probe subject="a" />);
    });
    await answerLatest('first');
    await tick(5000);
    await comeBack('visibilitychange');
    await comeBack('focus');
    await tick(5000);
    expect(pending).toHaveLength(2);
  });

  test('REREAD-3 two early returns wait for one catch-up read', async () => {
    await act(async () => {
      render(<Probe subject="a" />);
    });
    await tick(300);
    await comeBack('visibilitychange');
    await tick(200);
    await comeBack('focus');
    await tick(2000);
    expect(pending).toHaveLength(2);
  });

  test('REREAD-3 a document hidden when the catch-up fires reads nothing', async () => {
    await act(async () => {
      render(<Probe subject="a" />);
    });
    await tick(400);
    await comeBack('visibilitychange');
    setVisibility('hidden');
    await tick(2000);
    expect(pending).toHaveLength(1);
  });

  test('REREAD-3 unmounting clears a waiting catch-up', async () => {
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<Probe subject="a" />);
    });
    await tick(400);
    await comeBack('visibilitychange');
    view!.unmount();
    await tick(2000);
    expect(pending).toHaveLength(1);
  });
});

// REREAD-CLOCK-1: the gap is measured on two clocks. jest.setSystemTime moves
// Date.now() only (a device clock change); a spy stands in for performance.now()
// where the monotonic clock itself has to misbehave.
describe('REREAD-CLOCK-1 a return after a clock change reads at once', () => {
  const HOUR = 3600000;
  const moveWallClock = (ms: number) => jest.setSystemTime(Date.now() + ms);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function openPanel() {
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(<Probe subject="a" />);
    });
    await answerLatest('first');
    return view!;
  }

  test.each([
    ['set back one hour', -HOUR],
    ['set ahead one hour', HOUR],
  ])('REREAD-CLOCK-1 the clock %s: the pair reads once, at once, and nothing is left waiting', async (_name, jump) => {
    await openPanel();
    await tick(400);
    moveWallClock(jump);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
    await comeBack('focus');
    await tick(5000);
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 the clock set back while the screen was away for minutes: the next return reads', async () => {
    await openPanel();
    await tick(300000);
    moveWallClock(-HOUR);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
    // The next real return reads as usual.
    await tick(5000);
    await comeBack('focus');
    expect(pending).toHaveLength(3);
  });

  test('REREAD-CLOCK-1 a small step back inside the gap reads at once too', async () => {
    await openPanel();
    await tick(400);
    moveWallClock(-600);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 a clock set back to just after the last read: the wall gap looks short, and the return still reads', async () => {
    await openPanel();
    await tick(HOUR);
    // Wall gap 500, monotonic gap one hour: only the monotonic clock sees it.
    moveWallClock(500 - HOUR);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 the monotonic clock stood still in sleep while an hour passed: reads at once', async () => {
    await openPanel();
    await tick(5000);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
    // The last read was begun by a return, so on the monotonic clock alone this
    // return would get neither a read nor a catch-up.
    const before = performance.now();
    moveWallClock(HOUR);
    expect(performance.now()).toBe(before);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(3);
  });

  test.each([
    ['not a number', () => NaN],
    ['throwing', () => { throw new Error('no clock'); }],
  ])('REREAD-CLOCK-1 a monotonic clock that is %s: the return reads at once', async (_name, now) => {
    jest.spyOn(performance, 'now').mockImplementation(now);
    await openPanel();
    await tick(400);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 an infinite monotonic gap: the return reads at once', async () => {
    await openPanel();
    await tick(400);
    jest.spyOn(performance, 'now').mockReturnValue(Infinity);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 no performance.now at all: the return reads at once', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'performance')!;
    Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: undefined });
    try {
      await openPanel();
      await tick(400);
      await comeBack('visibilitychange');
      expect(pending).toHaveLength(2);
    } finally {
      Object.defineProperty(globalThis, 'performance', original);
    }
  });

  test('REREAD-CLOCK-1 a wall clock that is not a number: the return reads at once', async () => {
    await openPanel();
    await tick(400);
    jest.spyOn(Date, 'now').mockReturnValue(NaN);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 the catch-up waits for the rest of the larger gap', async () => {
    await openPanel();
    await tick(400);
    // Wall gap 700, monotonic gap 400: 300 ms are left, not 600.
    moveWallClock(300);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(1);
    await tick(299);
    expect(pending).toHaveLength(1);
    await tick(1);
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 the larger gap can be the monotonic one', async () => {
    await openPanel();
    await tick(400);
    // Wall gap 100, monotonic gap 400: 600 ms are left, not 900.
    moveWallClock(-300);
    await comeBack('visibilitychange');
    await tick(599);
    expect(pending).toHaveLength(1);
    await tick(1);
    expect(pending).toHaveLength(2);
  });

  test('REREAD-CLOCK-1 reload() takes both stamps again: a return soon after it waits for the rest of its gap', async () => {
    const read = jest.fn(async () => {});
    function ReloadProbe() {
      const reload = useRereadOnReturn(read);
      return <button type="button" onClick={reload}>Reload</button>;
    }
    await act(async () => {
      render(<ReloadProbe />);
    });
    await tick(5000);
    await act(async () => {
      screen.getByRole('button').click();
    });
    await tick(400);
    await comeBack('visibilitychange');
    await tick(599);
    expect(read).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test.each([
    ['back', -HOUR],
    ['ahead', HOUR],
  ])('REREAD-CLOCK-1 the clock set %s while a catch-up waits: it still fires on time, once', async (_name, jump) => {
    await openPanel();
    await tick(400);
    await comeBack('visibilitychange');
    moveWallClock(jump);
    await tick(599);
    expect(pending).toHaveLength(1);
    await tick(1);
    expect(pending).toHaveLength(2);
    await tick(5000);
    expect(pending).toHaveLength(2);
  });

  test.each([
    ['back', -HOUR],
    ['ahead', HOUR],
  ])('REREAD-CLOCK-1 the clock set %s between the two events of an early pair: the second reads and takes the catch-up with it', async (_name, jump) => {
    await openPanel();
    await tick(400);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(1);
    moveWallClock(jump);
    await comeBack('focus');
    expect(pending).toHaveLength(2);
    await tick(5000);
    expect(pending).toHaveLength(2);
  });

  // The ruling's cost: once the first event has read, a clock change before the
  // second looks the same as a sleep, so the second event reads again.
  test.each([
    ['back', -HOUR],
    ['ahead', HOUR],
  ])('REREAD-CLOCK-1 the clock set %s after the first event of a pair has read: one more read, never a lost one', async (_name, jump) => {
    await openPanel();
    await tick(5000);
    await comeBack('visibilitychange');
    expect(pending).toHaveLength(2);
    moveWallClock(jump);
    await comeBack('focus');
    expect(pending).toHaveLength(3);
    expect(pending[1].signal.aborted).toBe(true);
    await tick(5000);
    expect(pending).toHaveLength(3);
  });
});
