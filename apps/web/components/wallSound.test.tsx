/**
 * @jest-environment jsdom
 */

// The paired gym TV's sound control (WO-N1-02). The engine is the app's one
// sound engine (useGymSound); here it is faked so each test can say what state
// it is in and see exactly what the wall asked it to do.

import { act, fireEvent, render, screen } from '@testing-library/react';

import WallDisplay, { WALL_BELL_RECORDING_URL } from './WallDisplay';
import type { WallBoard } from '@/src/server/pilot/wallDisplay';

type Status = 'off' | 'arming' | 'on' | 'unavailable';

const sound = {
  enabled: false,
  ready: false,
  status: 'off' as Status,
  play: jest.fn(() => true),
  setEnabled: jest.fn(async (on: boolean) => on),
};

const setGymRecording = jest.fn();

jest.mock('./useGymSound', () => ({
  __esModule: true,
  default: () => sound,
  setGymRecording: (...args: unknown[]) => setGymRecording(...args),
}));

function board(): WallBoard {
  return {
    generated_at: '2026-08-03T18:30:00.000Z',
    gym_day: '2026-08-03',
    time_zone: 'America/New_York',
    name_mode: 'initials',
    sessions: [],
    on_floor: [],
    on_floor_total: 0,
    marquee: [],
    notice: null,
  } as WallBoard;
}

const PAIRED = { tv: { tv_name: 'Gym main' }, session: null, board: board(), board_status: 'ok' };

function pairedFetch() {
  return jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => PAIRED } as unknown as Response);
}

function unpairedFetch() {
  return jest.fn().mockImplementation(async (url: string) => {
    if (url.includes('/api/pilot/tv/session')) {
      return { ok: false, status: 401, json: async () => ({ error: 'TV_NOT_PAIRED' }) } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, board: { ...board(), scope: 'public' } }),
    } as unknown as Response;
  });
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setSound(status: Status) {
  sound.status = status;
  sound.enabled = status !== 'off';
  sound.ready = status === 'on';
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-08-03T18:30:00.000Z'));
  setSound('off');
  sound.play.mockClear();
  sound.setEnabled.mockClear();
  setGymRecording.mockClear();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('the TV sound control', () => {
  test('shows on a paired screen, and says sound is off until somebody turns it on', async () => {
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    const toggle = screen.getByRole('button', { name: 'Sound off' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Test bell' })).toBeNull();
    expect(sound.play).not.toHaveBeenCalled();
  });

  test('hands the engine the boxing-bell recording on a paired screen, and takes it back when unpaired (issue 1792 item 4)', async () => {
    // Jason 2026-10-21, "A: Free boxing-bell recording (Rec.)". The engine keeps its own bell until
    // the file loads, so a missing file changes nothing (ppbfSoundRecording.test.ts).
    expect(WALL_BELL_RECORDING_URL).toBe('/sounds/boxing-bell.wav');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    const view = render(<WallDisplay />);
    await settle();
    expect(setGymRecording).toHaveBeenCalledWith('bell', WALL_BELL_RECORDING_URL);
    view.unmount();
    expect(setGymRecording).toHaveBeenLastCalledWith('bell', null);

    setGymRecording.mockClear();
    global.fetch = unpairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    expect(setGymRecording).not.toHaveBeenCalled();
  });

  test('is absent on an unpaired screen, where the pair box stays the only control', async () => {
    global.fetch = unpairedFetch() as unknown as typeof fetch;
    const { container } = render(<WallDisplay />);
    await settle();
    expect(screen.queryByRole('group', { name: 'TV sound' })).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(1);
  });

  test('turning sound on is the press that starts audio, and rings the bell once to prove it', async () => {
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sound off' }));
    });
    expect(sound.setEnabled).toHaveBeenCalledWith(true);
    expect(sound.play.mock.calls).toEqual([['bell']]);
  });

  test('no bell when the browser refuses to start audio', async () => {
    sound.setEnabled.mockResolvedValueOnce(false);
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sound off' }));
    });
    expect(sound.play).not.toHaveBeenCalled();
  });

  test('with sound on, "Test bell" rings once per press and the switch turns it off', async () => {
    setSound('on');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Test bell' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test bell' }));
    expect(sound.play.mock.calls).toEqual([['bell'], ['bell']]);

    const toggle = screen.getByRole('button', { name: 'Sound on' });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(sound.setEnabled).toHaveBeenCalledWith(false);
    expect(sound.play.mock.calls).toEqual([['bell'], ['bell']]);
  });

  test.each([
    ['arming', 'Press for sound'],
    ['unavailable', 'No audio'],
  ] as const)('a %s engine says "%s" and offers no test bell', async (status, label) => {
    setSound(status);
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Test bell' })).toBeNull();
  });

  test.each([
    ['arming', 'Press for sound'],
    ['unavailable', 'No audio'],
  ] as const)('a %s engine: pressing "%s" turns sound on, never off', async (status, label) => {
    setSound(status);
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: label }));
    });
    expect(sound.setEnabled.mock.calls).toEqual([[true]]);
    expect(sound.play.mock.calls).toEqual([['bell']]);
  });

  test('a poll does not ring anything or touch the sound setting', async () => {
    setSound('on');
    const fetchMock = pairedFetch();
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    const reads = fetchMock.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await settle();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(reads);
    expect(sound.play).not.toHaveBeenCalled();
    expect(sound.setEnabled).not.toHaveBeenCalled();
    expect(screen.getAllByRole('group', { name: 'TV sound' })).toHaveLength(1);
  });

  test.each([
    ['held with a pointer', (button: HTMLElement) => fireEvent.pointerDown(button), true],
    ['held with the space bar', (button: HTMLElement) => fireEvent.keyDown(button, { key: ' ' }), true],
    ['held with Enter', (button: HTMLElement) => fireEvent.keyDown(button, { key: 'Enter' }), true],
    ['begun with no press the page hears (a remote)', () => {}, false],
    ['cancelled', (button: HTMLElement) => { fireEvent.pointerDown(button); fireEvent.pointerCancel(button); }, false],
    ['dropped by moving off', (button: HTMLElement) => { fireEvent.pointerDown(button); fireEvent.mouseLeave(button); }, false],
    ['begun on the keyboard, and then left', (button: HTMLElement) => { fireEvent.keyDown(button, { key: 'Enter' }); fireEvent.blur(button); }, false],
  ])('sound comes up by itself during a press that began on "Press for sound": %s', async (_how, begin, turnsOn) => {
    setSound('arming');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    const { rerender } = render(<WallDisplay />);
    await settle();
    begin(screen.getByRole('button', { name: 'Press for sound' }));
    setSound('on');
    rerender(<WallDisplay />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sound on' }));
    });
    expect(sound.setEnabled.mock.calls).toEqual([[turnsOn]]);
    // And that press decides nothing after itself.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sound on' }));
    });
    expect(sound.setEnabled.mock.calls[1]).toEqual([false]);
  });

  test('a key held down repeats: only its first beat says what the press means', async () => {
    setSound('arming');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    const { rerender } = render(<WallDisplay />);
    await settle();
    const button = screen.getByRole('button', { name: 'Press for sound' });
    fireEvent.keyDown(button, { key: ' ' });
    setSound('on');
    rerender(<WallDisplay />);
    fireEvent.keyDown(button, { key: ' ', repeat: true });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(sound.setEnabled.mock.calls).toEqual([[true]]);
  });

  test('a finger leaves the switch as it lifts, before its click: the press still counts', async () => {
    setSound('arming');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    const { rerender } = render(<WallDisplay />);
    await settle();
    const button = screen.getByRole('button', { name: 'Press for sound' });
    fireEvent.pointerDown(button);
    setSound('on');
    rerender(<WallDisplay />);
    fireEvent.pointerLeave(button);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(sound.setEnabled.mock.calls).toEqual([[true]]);
  });

  test('both sound controls carry the gym-floor size floor (--tap, --t-md)', async () => {
    setSound('on');
    global.fetch = pairedFetch() as unknown as typeof fetch;
    render(<WallDisplay />);
    await settle();
    for (const name of ['Sound on', 'Test bell']) {
      const button = screen.getByRole('button', { name });
      expect(button.style.minHeight).toBe('var(--tap)');
      expect(button.style.fontSize).toBe('var(--t-md)');
    }
  });
});
