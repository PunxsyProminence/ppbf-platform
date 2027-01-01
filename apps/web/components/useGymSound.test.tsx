/**
 * @jest-environment jsdom
 */

// Three promises this hook makes, all worth pinning because breaking one is
// silent: sound is OFF on anyone's own device until they ask (rule 1 of the
// design system's sound engine), it is ON for the gym's own screens (Jason
// 2026-12-26), and nothing here ever throws — a browser with no Web Audio, or a
// kiosk webview that refuses to start it, has to degrade to silence and an
// honest label rather than to an error in front of a child mid-session.
//
// jsdom has no AudioContext, which makes it exactly the "locked-down kiosk"
// case by default.

import { act, fireEvent, render, screen } from '@testing-library/react';

import { setGymTabletMark } from '@/src/lib/gymTabletMark';

import useGymSound, { playGymSound, resetGymSoundForTests, setGymSoundEnabled } from './useGymSound';
import SoundToggle from './SoundToggle';

function Probe({ gymTv }: { readonly gymTv?: boolean }) {
  const { enabled, ready, status } = useGymSound({ gymTv });
  return <p data-testid="probe">{`${status}/${String(enabled)}/${String(ready)}`}</p>;
}

beforeEach(() => {
  window.localStorage.clear();
  resetGymSoundForTests();
});

it('loads the design system engine as a global, not as a module export', () => {
  // ppbf-sound.js is a classic script on purpose — browsers block `import`
  // over file://, and every preview in that folder opens by double-clicking it
  // off disk. Importing it for the side effect is the documented usage.
  expect(typeof (globalThis as { PPBFSound?: unknown }).PPBFSound).toBe('function');
});

it('is off before anybody asks, and constructs no audio to find that out', () => {
  render(<Probe />);
  expect(screen.getByTestId('probe').textContent).toBe('off/false/false');
  expect(window.localStorage.getItem('ppbf.sound.enabled')).toBeNull();
});

it('plays nothing, and returns false, while sound is off', () => {
  render(<Probe />);
  for (const voice of ['bell', 'stamp', 'latch', 'accept', 'refuse', 'knock', 'chalk', 'card'] as const) {
    expect(playGymSound(voice)).toBe(false);
  }
});

it('says audio is unavailable rather than showing an on switch that does nothing', async () => {
  // No AudioContext in jsdom: the engine's enable() catches it and reports
  // failure, and the control has to repeat that honestly.
  render(<Probe />);
  await act(async () => {
    await setGymSoundEnabled(true);
  });

  expect(screen.getByTestId('probe').textContent).toBe('unavailable/true/false');
  expect(playGymSound('bell')).toBe(false);
});

it('reports a stored preference as waiting, not as live, until the page is touched', () => {
  // A preference is consent. It is not a user gesture, and no browser starts
  // audio without one.
  window.localStorage.setItem('ppbf.sound.enabled', '1');
  render(<Probe />);
  expect(screen.getByTestId('probe').textContent).toBe('arming/true/false');
});

it('shares one engine and one state across every component that asks', async () => {
  render(<><Probe /><Probe /></>);
  const [first, second] = screen.getAllByTestId('probe');
  expect(first.textContent).toBe(second.textContent);

  await act(async () => {
    await setGymSoundEnabled(true);
  });

  expect(first.textContent).toBe('unavailable/true/false');
  expect(second.textContent).toBe(first.textContent);
});

it('writes the preference off when it is switched off, even with no engine built', async () => {
  window.localStorage.setItem('ppbf.sound.enabled', '1');
  render(<Probe />);
  await act(async () => {
    await setGymSoundEnabled(false);
  });

  expect(screen.getByTestId('probe').textContent).toBe('off/false/false');
  expect(window.localStorage.getItem('ppbf.sound.enabled')).toBe('0');
});

describe("the gym's own screens", () => {
  const said = () => screen.getByTestId('probe').textContent;
  const kept = () => window.localStorage.getItem('ppbf.sound.enabled');
  /** A browser's audio, stopped until a press and able to stop again (a locked tablet). */
  class Audio {
    static last: Audio;
    state = 'suspended';
    currentTime = 0;
    sampleRate = 8000;
    destination = {};
    constructor() { Audio.last = this; }
    async resume() { this.state = 'running'; }
    createGain() { return { gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
    createOscillator() { return { frequency: { setValueAtTime() {} }, connect() {}, disconnect() {}, start() {}, stop() {} }; }
    createBuffer(_c: number, n: number) { return { getChannelData: () => new Float32Array(n) }; }
    createBufferSource() { return { connect() {}, disconnect() {}, start() {} }; }
    createBiquadFilter() { return { frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, Q: {}, connect() {}, disconnect() {} }; }
  }
  const press = () => act(async () => { fireEvent.pointerDown(document.body); await Promise.resolve(); });
  beforeEach(() => { (globalThis as { AudioContext?: unknown }).AudioContext = Audio; });
  afterEach(() => { delete (globalThis as { AudioContext?: unknown }).AudioContext; });

  it('a marked gym tablet starts with sound waiting, the first tap starts it, and nothing is kept as a choice', async () => {
    setGymTabletMark(true);
    render(<Probe />);
    expect(said()).toBe('arming/true/false');
    await press();
    expect(said()).toBe('on/true/true');
    expect(playGymSound('chalk')).toBe(true);
    expect(kept()).toBeNull();
  });

  it('marking this device turns its sound on, and unmarking it turns it off again', async () => {
    render(<Probe />);
    expect(said()).toBe('off/false/false');
    await act(async () => { setGymTabletMark(true); });
    await press();
    expect(said()).toBe('on/true/true');
    await act(async () => { setGymTabletMark(false); });
    expect(said()).toBe('off/false/false');
    expect(playGymSound('bell')).toBe(false);
    expect(kept()).toBeNull();
    await act(async () => { setGymTabletMark(true); });
    expect(said()).toBe('arming/true/false');
  });

  it('sound turned off on a gym tablet stays off, over a reload and a new mark', async () => {
    setGymTabletMark(true);
    const view = render(<Probe />);
    await press();
    await act(async () => { await setGymSoundEnabled(false); });
    view.unmount();
    resetGymSoundForTests();
    render(<Probe />);
    expect(said()).toBe('off/false/false');
    await act(async () => { setGymTabletMark(false); setGymTabletMark(true); });
    expect(said()).toBe('off/false/false');
  });

  it('a phone that asked for sound keeps it when it is unmarked', async () => {
    window.localStorage.setItem('ppbf.sound.enabled', '1');
    setGymTabletMark(true);
    render(<Probe />);
    await press();
    await act(async () => { setGymTabletMark(false); });
    expect(said()).toBe('on/true/true');
  });

  it('the paired TV starts with sound, with no press where its browser allows it, and stops being the TV when it goes', async () => {
    const view = render(<Probe gymTv />);
    await act(async () => { await Promise.resolve(); });
    expect(said()).toBe('on/true/true');
    expect(kept()).toBeNull();
    view.rerender(<Probe gymTv={false} />);
    expect(said()).toBe('off/false/false');
  });

  it('a TV turned off while it was still trying to start stays off', async () => {
    const resume = jest.spyOn(Audio.prototype, 'resume').mockResolvedValue(undefined);
    render(<Probe gymTv />);
    await act(async () => { await setGymSoundEnabled(false); });
    Audio.last.state = 'running'; // the browser lets it start after all
    await act(async () => { await new Promise((done) => setTimeout(done, 250)); });
    expect(said()).toBe('off/false/false');
    expect(playGymSound('bell')).toBe(false);
    resume.mockRestore();
  });

  it.each([
    ['a phone', false, false],
    ['a marked gym tablet', true, false],
    ['the TV', false, true],
  ])('off pressed while sound is still starting is what is kept, on %s', async (_device, marked, gymTv) => {
    let start: () => void = () => {};
    const resume = jest.spyOn(Audio.prototype, 'resume').mockImplementation(function resumeLater(this: Audio) {
      return new Promise<void>((done) => { start = () => { this.state = 'running'; done(); }; });
    });
    if (marked) setGymTabletMark(true);
    const view = render(<Probe gymTv={gymTv} />);
    let on: Promise<boolean> = Promise.resolve(true);
    await act(async () => { on = setGymSoundEnabled(true); });
    await act(async () => { await setGymSoundEnabled(false); });
    await act(async () => { start(); await on; await new Promise((done) => setTimeout(done, 150)); });
    expect(said()).toBe('off/false/false');
    expect(playGymSound('bell')).toBe(false);
    expect(kept()).toBe('0');
    view.unmount();
    resetGymSoundForTests();
    render(<Probe gymTv={gymTv} />);
    expect(said()).toBe('off/false/false');
    resume.mockRestore();
  });

  it('sound turned on is kept once it plays, and not when this browser refuses it', async () => {
    render(<Probe />);
    await act(async () => { await setGymSoundEnabled(true); });
    expect(kept()).toBe('1');
    await act(async () => { await setGymSoundEnabled(false); });
    resetGymSoundForTests();
    window.localStorage.clear();
    const resume = jest.spyOn(Audio.prototype, 'resume').mockRejectedValue(new Error('no'));
    await act(async () => { await setGymSoundEnabled(true); });
    expect(kept()).toBeNull();
    resume.mockRestore();
  });

  it('a tablet that was locked lost its audio: it says so at the next sound, and the next tap starts it again', async () => {
    setGymTabletMark(true);
    render(<Probe />);
    await press();
    Audio.last.state = 'interrupted';
    await act(async () => { expect(playGymSound('stamp')).toBe(false); });
    expect(said()).toBe('arming/true/false');
    await press();
    expect(playGymSound('stamp')).toBe(true);
  });

  it('pressing the switch itself while sound is waiting starts it, never turns it off', async () => {
    setGymTabletMark(true);
    render(<SoundToggle />);
    const button = screen.getByRole('button');
    expect(button.textContent).toContain('Sound waiting');
    await act(async () => { fireEvent.pointerDown(button); await Promise.resolve(); });
    await act(async () => { fireEvent.click(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound on');
    await act(async () => { fireEvent.pointerDown(button); fireEvent.click(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound off');
    expect(kept()).toBe('0');
  });

  it('the space bar on the waiting switch starts it too: its click comes only when the key is let go', async () => {
    setGymTabletMark(true);
    render(<SoundToggle />);
    const button = screen.getByRole('button');
    await act(async () => { fireEvent.keyDown(button, { key: ' ' }); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound waiting');
    await act(async () => { fireEvent.click(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound on');
  });

  it('a press on the switch that is dropped before it lands leaves nothing behind for the next one', async () => {
    setGymTabletMark(true);
    render(<SoundToggle />);
    const button = screen.getByRole('button');
    await act(async () => { fireEvent.pointerDown(button); fireEvent.pointerCancel(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound waiting');
    await press(); // somewhere else on the page
    expect(button.textContent).toContain('Sound on');
    await act(async () => { fireEvent.click(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound off');
  });

  it('sound that starts while the waiting switch is held stays on when it is let go', async () => {
    setGymTabletMark(true);
    render(<SoundToggle />);
    const button = screen.getByRole('button');
    await act(async () => { fireEvent.pointerDown(button); await Promise.resolve(); });
    await press(); // a second finger, elsewhere
    expect(button.textContent).toContain('Sound on');
    await act(async () => { fireEvent.click(button); await Promise.resolve(); });
    expect(button.textContent).toContain('Sound on');
    expect(kept()).toBe('1');
  });
});

describe('the opt-in control', () => {
  it('names its state in words and in a glyph, never in colour alone', () => {
    render(<SoundToggle />);
    const button = screen.getByRole('button');
    expect(button.textContent).toContain('Sound off');
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('says so plainly when this browser will not give it audio', async () => {
    render(<SoundToggle />);
    const button = screen.getByRole('button');

    await act(async () => {
      button.click();
    });

    // Not "Sound on". jsdom has no Web Audio, and neither does a locked-down
    // kiosk webview.
    expect(button.textContent).toContain('No audio');
  });
});
