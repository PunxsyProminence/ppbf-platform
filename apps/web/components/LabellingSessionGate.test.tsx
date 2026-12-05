/**
 * @jest-environment jsdom
 */

// The page gate that draws for a labelling session (PUNCH-1 4b; 4b-Q1 A
// condition 2: "a stale or expired mode still drawing the page"). The server
// refuses every request of an ended mode; what this pins is that the page also
// stops DRAWING it, and that nothing but the server's "labelling" draws the
// labelling view.

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import LabellingSessionGate, { LABELLING_RECHECK_MS } from './LabellingSessionGate';
import { leaveLabelling, readLabellingMode, type LabellingModeRead } from './labellingModeClient';

jest.mock('./labellingModeClient', () => ({
  ...jest.requireActual('./labellingModeClient'),
  readLabellingMode: jest.fn(),
  leaveLabelling: jest.fn(),
}));

const mockRead = readLabellingMode as jest.MockedFunction<typeof readLabellingMode>;
const mockLeave = leaveLabelling as jest.MockedFunction<typeof leaveLabelling>;

const NOW = Date.parse('2026-12-05T16:00:00Z');

function labelling(endsInMs: number): LabellingModeRead {
  return {
    kind: 'labelling',
    state: { displayName: 'Coach Sample', endsAtLocalMs: Date.now() + endsInMs, picker: [] },
  };
}

async function draw() {
  await act(async () => {
    render(
      <LabellingSessionGate
        renderLabelling={(state) => <p>labelling view for {state.displayName}</p>}
        renderNotLabelling={() => <p>ordinary gate</p>}
      />,
    );
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockRead.mockReset();
  mockLeave.mockReset();
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

test('draws the labelling view only when the server says labelling', async () => {
  mockRead.mockResolvedValue(labelling(30 * 60_000));
  await draw();
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();
  expect(screen.queryByText('ordinary gate')).not.toBeInTheDocument();
  expect(mockLeave).not.toHaveBeenCalled();
});

test('not labelling draws the page ordinary gate, never the labelling view', async () => {
  mockRead.mockResolvedValue({ kind: 'not_labelling' });
  await draw();
  expect(screen.getByText('ordinary gate')).toBeInTheDocument();
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
});

test('while checking, neither view is drawn', async () => {
  mockRead.mockReturnValue(new Promise(() => undefined));
  await draw();
  expect(screen.getByText('Checking access')).toBeInTheDocument();
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
  expect(screen.queryByText('ordinary gate')).not.toBeInTheDocument();
});

test('an error draws only a retry, and the retry asks again', async () => {
  mockRead.mockResolvedValueOnce({ kind: 'error' });
  await draw();
  expect(screen.getByText('Unable to verify access')).toBeInTheDocument();
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
  expect(screen.queryByText('ordinary gate')).not.toBeInTheDocument();

  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
  });
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();
});

test('a failed read (a throw) is an error, never labelling', async () => {
  mockRead.mockRejectedValue(new Error('boom'));
  await draw();
  expect(screen.getByText('Unable to verify access')).toBeInTheDocument();
});

test('when the end time passes the view is taken down and /login loads', async () => {
  mockRead.mockResolvedValue(labelling(LABELLING_RECHECK_MS * 2 + 1_000));
  await draw();
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();

  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS * 2);
  });
  expect(mockLeave).not.toHaveBeenCalled();
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();

  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(mockLeave).toHaveBeenCalledWith();
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
  expect(screen.getByText('Labelling mode has ended')).toBeInTheDocument();
});

test('a tablet that slept past the end leaves as soon as it wakes', async () => {
  mockRead.mockResolvedValue(labelling(5 * 60_000));
  await draw();
  // The clock jumps past the end with no interval having fired (the tablet slept).
  jest.setSystemTime(NOW + 6 * 60_000);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
});

test('on waking, a mode the server has ended stops drawing', async () => {
  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await draw();
  mockRead.mockResolvedValueOnce({ kind: 'not_labelling' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
});

test('on waking, a server error keeps the view (the server still refuses each request)', async () => {
  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await draw();
  mockRead.mockResolvedValueOnce({ kind: 'error' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mockLeave).not.toHaveBeenCalled();
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();
});

test('while visible, each 15-second check asks the server too: a mode ended elsewhere stops drawing', async () => {
  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await draw();
  mockRead.mockResolvedValue({ kind: 'not_labelling' });
  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(mockLeave).toHaveBeenCalledWith();
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
});

test('a different labeller (switched in another tab) stops drawing this one and loads the hand-over screen', async () => {
  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await draw();
  mockRead.mockResolvedValue({
    kind: 'labelling',
    state: { displayName: 'Coach Other', endsAtLocalMs: Date.now() + 30 * 60_000, picker: [] },
  });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(mockLeave).toHaveBeenCalledWith('/teach-shadow/labelling');
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
  expect(screen.getByText('The labeller has changed')).toBeInTheDocument();
});

test('the same labeller on a re-read keeps the view', async () => {
  mockRead.mockResolvedValue(labelling(30 * 60_000));
  await draw();
  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS * 3);
  });
  expect(mockRead.mock.calls.length).toBeGreaterThanOrEqual(4);
  expect(mockLeave).not.toHaveBeenCalled();
  expect(screen.getByText('labelling view for Coach Sample')).toBeInTheDocument();
});

test('a page restored from the back-forward cache asks the server again', async () => {
  mockRead.mockResolvedValueOnce(labelling(30 * 60_000));
  await draw();
  mockRead.mockResolvedValue({ kind: 'not_labelling' });
  const restored = new Event('pageshow') as PageTransitionEvent;
  Object.defineProperty(restored, 'persisted', { value: true });
  await act(async () => {
    window.dispatchEvent(restored);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
});

test('the view comes down at the end time itself, not up to 15 seconds later', async () => {
  mockRead.mockResolvedValue(labelling(LABELLING_RECHECK_MS + 2_000));
  await draw();
  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS + 1_999);
  });
  expect(mockLeave).not.toHaveBeenCalled();
  await act(async () => {
    jest.advanceTimersByTime(1);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
});

test("setting the device's clock back does not keep the view up past the end", async () => {
  mockRead.mockResolvedValueOnce(labelling(10 * 60_000));
  await draw();
  // Re-reads from here on answer "labelling" with the end moved by the clock: only the monotonic clock still holds.
  mockRead.mockImplementation(async () => labelling(10 * 60_000));
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  jest.setSystemTime(Date.now() - 30 * 60_000);
  await act(async () => {
    jest.advanceTimersByTime(9 * 60_000);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/labelling view/)).not.toBeInTheDocument();
});

test('the gate screens are on the kiosk surface', async () => {
  mockRead.mockResolvedValue({ kind: 'error' });
  await draw();
  expect(screen.getByRole('main')).toHaveAttribute('data-surface', 'kiosk');
});

test('it leaves once, however many checks see the end', async () => {
  mockRead.mockResolvedValue(labelling(1_000));
  await draw();
  await act(async () => {
    jest.advanceTimersByTime(LABELLING_RECHECK_MS * 4);
  });
  expect(mockLeave).toHaveBeenCalledTimes(1);
});
