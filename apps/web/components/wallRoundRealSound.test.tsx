/**
 * @jest-environment jsdom
 */

// The wall's round bell through the REAL sound path (WO-N1-04): the app's useGymSound hook and the
// design system's engine, with only the browser's Web Audio faked. A paired TV starts with sound on
// (Jason 2026-12-26): where its browser lets audio start with no press it rings by itself, and
// elsewhere the first press of the remote starts it. Nothing here mocks playGymSound.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { resetGymSoundForTests } from './useGymSound';
import WallDisplay from './WallDisplay';
import type { RoundTimerView } from '@/src/server/pilot/roundTimers';
import type { WallBoard } from '@/src/server/pilot/wallDisplay';

type Node = { connect: jest.Mock; disconnect: jest.Mock; [key: string]: unknown };
const param = () => ({ value: 0, setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() });
const node = (extra: Record<string, unknown> = {}): Node => ({ connect: jest.fn(), disconnect: jest.fn(), ...extra });

class FakeAudioContext {
  static oscillators = 0;
  /** Whether this browser lets audio start with no press; a press always does. */
  static allowed = false;
  static last: FakeAudioContext;
  state = 'suspended';
  constructor() {
    FakeAudioContext.last = this;
  }
  sampleRate = 8000;
  destination = node();
  get currentTime() {
    return Date.now() / 1000;
  }
  resume() {
    // As Chrome does it: refused, the promise waits for a press that never reaches this call.
    if (!FakeAudioContext.allowed) return new Promise<void>(() => {});
    this.state = 'running';
    return Promise.resolve();
  }
  createGain() {
    return node({ gain: param() });
  }
  createOscillator() {
    FakeAudioContext.oscillators += 1;
    return node({ type: 'sine', frequency: param(), start: jest.fn(), stop: jest.fn() });
  }
  createBuffer(_c: number, length: number) {
    return { getChannelData: () => new Float32Array(length) };
  }
  createBufferSource() {
    return node({ buffer: null, start: jest.fn() });
  }
  createBiquadFilter() {
    return node({ type: 'lowpass', frequency: param(), Q: { value: 0 } });
  }
}

const T0 = Date.parse('2026-10-12T18:00:00.000Z');

function board(): WallBoard {
  return {
    generated_at: '2026-10-12T18:00:00.000Z',
    gym_day: '2026-10-12',
    time_zone: 'America/New_York',
    name_mode: 'initials',
    sessions: [],
    on_floor: [],
    on_floor_total: 0,
    marquee: [],
    notice: null,
  } as WallBoard;
}

function timerAt(secondsLeft: number): RoundTimerView {
  return { state: 'running', phase: 'work', round: 1, rounds_total: 3, round_seconds: 30, rest_seconds: 15, seconds_left: secondsLeft, is_paused: false };
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  FakeAudioContext.oscillators = 0;
  FakeAudioContext.allowed = false;
  resetGymSoundForTests();
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ tv: { tv_name: 'Gym main' }, session: { run_id: 'ssrun_1', timer: timerAt(Math.max(1, 5 - Math.floor((Date.now() - T0) / 1000))) }, board: board(), board_status: 'ok' }),
  })) as unknown as typeof fetch;
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  window.localStorage.clear();
});

async function seconds(n: number) {
  for (let i = 0; i < n; i += 1) {
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await settle();
  }
}

test('a paired TV nobody has touched rings the end of the round by itself, where its browser lets it', async () => {
  FakeAudioContext.allowed = true;
  render(<WallDisplay />);
  await settle();
  expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
  expect(FakeAudioContext.oscillators).toBe(0);
  await seconds(6);
  // The bell is five partials: the engine was asked to play it.
  expect(FakeAudioContext.oscillators).toBeGreaterThanOrEqual(5);
  // Nobody chose anything on this TV, so nothing is kept as a choice.
  expect(window.localStorage.getItem('ppbf.sound.enabled')).toBeNull();
});

test('where the browser wants a press the TV says so, and the first press of the remote starts the bell', async () => {
  render(<WallDisplay />);
  await settle();
  // Past the second it tries for by itself.
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
  }
  expect(screen.getByRole('button', { name: 'Press for sound' })).toBeInTheDocument();
  FakeAudioContext.allowed = true;
  await act(async () => {
    fireEvent.keyDown(document.body, { key: 'Enter' });
  });
  await settle();
  expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
  expect(FakeAudioContext.oscillators).toBe(0);
  await seconds(5);
  expect(FakeAudioContext.oscillators).toBeGreaterThanOrEqual(5);
});

// The hook starts a waiting TV's audio on the first press anywhere, and leaves the switch's own press
// to the switch: started first, the click that follows would read "on" and turn it off (Codex review).
test.each([
  ['a pointer', (button: HTMLElement) => fireEvent.pointerDown(button)],
  ['the space bar', (button: HTMLElement) => fireEvent.keyDown(button, { key: ' ' })],
])('"Press for sound" pressed with %s turns sound on and rings the bell', async (_how, begin) => {
  render(<WallDisplay />);
  await settle();
  FakeAudioContext.allowed = true;
  await act(async () => {
    begin(screen.getByRole('button', { name: 'Press for sound' }));
  });
  await settle();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Press for sound' }));
  });
  await settle();
  expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
  expect(FakeAudioContext.oscillators).toBe(5);
  expect(window.localStorage.getItem('ppbf.sound.enabled')).toBe('1');
});

test.each([
  ['a pointer', (button: HTMLElement) => fireEvent.pointerDown(button)],
  ['the space bar', (button: HTMLElement) => fireEvent.keyDown(button, { key: ' ' })],
])('the start that needs no press finishes while the switch is held with %s: letting go keeps sound on', async (_how, begin) => {
  render(<WallDisplay />);
  await settle();
  await act(async () => {
    begin(screen.getByRole('button', { name: 'Press for sound' }));
  });
  FakeAudioContext.last.state = 'running';
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  await settle();
  const button = screen.getByRole('button', { name: 'Sound on' });
  await act(async () => {
    fireEvent.click(button);
  });
  await settle();
  expect(screen.getByRole('button', { name: 'Sound on' })).toBeInTheDocument();
  expect(window.localStorage.getItem('ppbf.sound.enabled')).toBe('1');
});

test('a TV somebody turned off stays off, even where its browser would let it ring, and the clock still shows', async () => {
  FakeAudioContext.allowed = true;
  window.localStorage.setItem('ppbf.sound.enabled', '0');
  render(<WallDisplay />);
  await settle();
  await seconds(6);
  expect(screen.getByRole('button', { name: 'Sound off' })).toBeInTheDocument();
  expect(FakeAudioContext.oscillators).toBe(0);
  expect(screen.getByRole('region', { name: 'Round clock' })).toBeInTheDocument();
});
