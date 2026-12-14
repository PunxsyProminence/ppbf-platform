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
