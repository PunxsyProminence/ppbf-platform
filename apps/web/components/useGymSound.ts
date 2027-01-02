'use client';

/**
 * THE GYM'S SOUND, WIRED IN.
 *
 * design-system/ppbf-sound.js has been a complete Web Audio engine — bell,
 * stamp, latch, accept, refuse, all synthesized from oscillators, zero assets —
 * with no caller anywhere in the app. This is the seam between it and React.
 *
 * IT ENFORCES THE ENGINE'S FIVE RULES RATHER THAN RESTATING THEM:
 *
 * 1. OFF ON ANYONE'S OWN DEVICE. Nothing here constructs an AudioContext until
 *    somebody clicks the toggle. A first-time visitor makes no noise and is
 *    asked nothing. The gym's own screens start with sound on: a marked gym
 *    tablet and a paired TV (Jason 2026-12-26: sound on for the gym TV and the
 *    coach tablet, phones quiet unless switched on). "Sound off" pressed on one
 *    of those is kept, as on any device.
 * 2. NEVER THE ONLY CHANNEL. Enforced at the call sites, not here — every
 *    play() in this app sits beside a visible change that already carries the
 *    whole message. play() returning false is therefore never a loss of
 *    information, which is why it is safe to call unconditionally.
 * 3. STATE CHANGES ONLY. This hook arms audio on the first gesture but never
 *    SOUNDS on one: arming is silent. Nothing here is bound to hover or focus.
 * 4. THE FLOOR IS LOUD. The visual channel carries the whole message there, as
 *    it always did.
 * 5. ONE AT A TIME. The engine drops an overlapping call itself.
 *
 * ONE ENGINE, NOT ONE PER COMPONENT. Three components ask for sound (the
 * toggle, the training card, the athlete workspace). Three AudioContexts would
 * be three hardware audio graphs for one tablet speaker, and browsers cap how
 * many a page may open. The engine, the preference and the live state are
 * module state, published through useSyncExternalStore — the same pattern
 * roleSession.ts already uses for the other piece of cross-component browser
 * state in this app.
 *
 * IT NEVER THROWS. A blocked AudioContext, a locked-down kiosk webview, a
 * browser with no Web Audio at all: every one of those degrades to silence and
 * an honest label. None of them is an error worth showing a child mid-session.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';

/* A side-effect import, exactly as ppbf-sound.js documents at its line 45. The
   file is a classic script that defines one global, deliberately — browsers
   block `import` over file:// and every preview in that folder opens by
   double-clicking it off disk. Loading it declares a class and assigns it; it
   touches no window, no document and no AudioContext, so it is inert in the
   server render pass too. */
import '@/../../design-system/ppbf-sound.js';

import { isGymTabletMarked, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';

/** The eight voices the design system synthesizes. */
export type GymVoice = 'bell' | 'stamp' | 'latch' | 'accept' | 'refuse' | 'knock' | 'chalk' | 'card';

/** The engine's surface, as this app uses it. */
interface SoundEngine {
  readonly enabled: boolean;
  readonly running: boolean;
  enable(options?: { remember?: boolean }): Promise<boolean>;
  enableUnpressed(): Promise<boolean>;
  setEnabled(on: boolean, options?: { remember?: boolean }): Promise<boolean>;
  play(name: GymVoice): boolean;
  /** A recording to ring in place of a synthesized voice, or null for the synthesized one. */
  setRecording?(name: GymVoice, url: string | null): void;
}

declare global {
  interface Window {
    PPBFSound?: new (options?: { volume?: number }) => SoundEngine;
  }
}

/**
 * Four states, because "the listener asked for sound" and "sound works" are
 * different facts and a control that conflates them lies.
 *
 *   off          nobody asked. The default, and the only state a first visit has
 *                on anything but one of the gym's own screens.
 *   arming       asked for, on a page that has not been touched yet. No browser
 *                will start audio outside a user gesture, so this is the honest
 *                state after a reload — not "on".
 *   on           audio is live. play() will actually make a sound.
 *   unavailable  asked for, and this browser refused. Says so instead of
 *                showing an "on" switch that does nothing.
 */
export type GymSoundStatus = 'off' | 'arming' | 'on' | 'unavailable';

export interface GymSoundSnapshot {
  /** What the listener asked for (kept across visits), or what one of the gym's own screens starts with. */
  readonly enabled: boolean;
  /** Whether audio is live right now. Never persisted — it cannot be. */
  readonly ready: boolean;
  readonly status: GymSoundStatus;
}

const OFF: GymSoundSnapshot = { enabled: false, ready: false, status: 'off' };
const LIVE: GymSoundSnapshot = { enabled: true, ready: true, status: 'on' };
const WAITING: GymSoundSnapshot = { enabled: true, ready: false, status: 'arming' };

/* The engine's own key (ppbf-sound.js, STORAGE_KEY). Read here so the first
   paint can label the control without constructing anything, and written here
   alone: "off" at once, "on" only once audio is live and nobody has pressed
   "off" since. The engine is told to store nothing. */
const PREFERENCE_KEY = 'ppbf.sound.enabled';

let engine: SoundEngine | null = null;
let snapshot: GymSoundSnapshot = OFF;
let hydrated = false;
let armInFlight: Promise<boolean> | null = null;
const listeners = new Set<() => void>();
/** Recordings a surface asked to ring in place of a synthesized voice (the gym TV's bell, #1792). */
const recordings = new Map<GymVoice, string>();

function publish(next: GymSoundSnapshot): void {
  snapshot = next;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** What somebody chose on this device; null while nobody has. */
function readPreference(): boolean | null {
  try {
    const kept = globalThis.localStorage?.getItem(PREFERENCE_KEY) ?? null;
    return kept === null ? null : kept === '1';
  } catch {
    // Blocked in private mode and in some embedded webviews. A sound
    // preference is never worth breaking a page over.
    return null;
  }
}

/** A paired gym TV is on the screen (WallDisplay). Whether a device is a gym tablet is its own mark. */
let gymTvShown = false;

/** Somebody's choice first; without one, the gym's own screens have sound and nothing else does. */
function wanted(): boolean {
  return readPreference() ?? (gymTvShown || isGymTabletMarked());
}

/** This device became one of the gym's own screens, or stopped being one. A choice made here stands. */
function reconsider(): void {
  if (!hydrated || wanted() === snapshot.enabled) return;
  if (!snapshot.enabled) {
    publish(WAITING);
    return;
  }
  publish(OFF);
  void engine?.setEnabled(false, { remember: false }).catch(() => {});
}

function keepPreference(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(PREFERENCE_KEY, on ? '1' : '0');
  } catch {
    /* same */
  }
}

/** The one engine. Constructed lazily, and never before it is wanted. */
function getEngine(): SoundEngine | null {
  if (engine) {
    return engine;
  }
  try {
    const Ctor = typeof window === 'undefined' ? undefined : window.PPBFSound;
    engine = Ctor ? new Ctor() : null;
    for (const [name, url] of recordings) engine?.setRecording?.(name, url);
  } catch {
    engine = null;
  }
  return engine;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): GymSoundSnapshot {
  if (!hydrated) {
    hydrated = true;
    if (wanted()) {
      // Opted in on an earlier visit, or one of the gym's own screens. Audio is
      // NOT live yet: neither is a gesture, and only a gesture starts a
      // browser's audio.
      snapshot = WAITING;
    }
  }
  return snapshot;
}

/** The server has no preference and no audio. Both are browser facts. */
function getServerSnapshot(): GymSoundSnapshot {
  return OFF;
}

/**
 * Bring the audio context up. MUST run inside a user gesture — every browser
 * requires one, and the engine's enable() says so in its own doc comment.
 *
 * De-duplicated: several components hold this hook and each arms on the first
 * gesture, which without the guard would be four enable() calls racing for one
 * context. Stores nothing: a first tap on a gym tablet starts its sound, and
 * is nobody's choice to keep.
 */
function arm(): Promise<boolean> {
  if (snapshot.ready) {
    return Promise.resolve(true);
  }
  if (armInFlight) {
    return armInFlight;
  }

  const attempt = (async () => {
    const snd = getEngine();
    let live = false;
    if (snd) {
      try {
        live = await snd.enable({ remember: false });
      } catch {
        live = false;
      }
    }
    if (!snapshot.enabled) {
      // Switched off while this was starting up. The listener's last word
      // wins: do not publish over their "off", and mute what just came up.
      if (live) {
        try {
          await snd?.setEnabled(false, { remember: false });
        } catch {
          /* best effort */
        }
      }
      return false;
    }

    publish(live ? LIVE : { enabled: true, ready: false, status: 'unavailable' });
    return live;
  })();

  armInFlight = attempt;
  void attempt.then(
    () => { armInFlight = null; },
    () => { armInFlight = null; },
  );
  return attempt;
}

/**
 * A TV has nobody to press it after a reload. Where its browser lets audio
 * start with no press, it starts; elsewhere the screen goes on waiting for one.
 */
async function startUnpressed(): Promise<void> {
  const live = (await getEngine()?.enableUnpressed()) ?? false;
  if (!live) return;
  if (snapshot.enabled) publish(LIVE);
  else await engine?.setEnabled(false, { remember: false });
}

/**
 * Turn sound on or off. MUST be called from inside a click/keydown handler
 * when turning it ON, for the same reason arm() must.
 */
export async function setGymSoundEnabled(on: boolean): Promise<boolean> {
  if (!on) {
    publish(OFF);
    // Written directly as well as through the engine: the engine may never
    // have been constructed on this visit, and a preference left saying "on"
    // after somebody switched it off is the one storage failure that matters.
    keepPreference(false);
    try {
      await engine?.setEnabled(false);
    } catch {
      /* muting is best-effort; the preference above is the durable part */
    }
    return false;
  }

  publish(WAITING);
  // arm() answers no when somebody pressed "off" while it was starting, so that "off" stands.
  const live = await arm();
  if (live) keepPreference(true);
  return live;
}

/**
 * Fire a voice. Safe to call unconditionally and from anywhere: silent and
 * false when sound is off, unsupported, or still busy with another voice.
 */
export function playGymSound(name: GymVoice): boolean {
  try {
    // A tablet that was locked, or a TV that slept, can come back with its audio stopped: this sound
    // is lost, the switch says "waiting", and the next tap starts it again.
    if (snapshot.ready && engine && !engine.running) publish(WAITING);
    return engine?.play(name) ?? false;
  } catch {
    return false;
  }
}

/**
 * Ring a recording in place of a synthesized voice, or pass null to go back to the synthesized one.
 * The engine fetches the file once audio is live; until it has loaded, or if it never does, the
 * synthesized voice plays as before (ppbf-sound.js setRecording).
 */
export function setGymRecording(name: GymVoice, url: string | null): void {
  if (url) recordings.set(name, url);
  else recordings.delete(name);
  try {
    engine?.setRecording?.(name, url);
  } catch {
    /* the synthesized voice stays */
  }
}

/** Test seam. Nothing in the app calls this. */
export function resetGymSoundForTests(): void {
  engine = null;
  snapshot = OFF;
  hydrated = false;
  armInFlight = null;
  gymTvShown = false;
  listeners.clear();
  recordings.clear();
}

export interface GymSound {
  /** What the listener asked for. */
  readonly enabled: boolean;
  /** Whether a play() call would actually be audible. */
  readonly ready: boolean;
  readonly status: GymSoundStatus;
  /** Safe to call unconditionally. Returns whether a sound was started. */
  play: (name: GymVoice) => boolean;
  /** Call from inside a click/keydown handler — browsers require the gesture. */
  setEnabled: (on: boolean) => Promise<boolean>;
}

/** gymTv: this is the paired gym TV, which starts with sound on and tries to start it with no press. */
export default function useGymSound({ gymTv = false }: { readonly gymTv?: boolean } = {}): GymSound {
  const state = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => subscribeGymTabletMark(reconsider), []);
  useEffect(() => {
    if (!gymTv) return undefined;
    gymTvShown = true;
    reconsider();
    return () => {
      gymTvShown = false;
      reconsider();
    };
  }, [gymTv]);

  /* Somebody who opted in on an earlier visit still needs a gesture before a
     browser will start audio. So the first interaction anywhere on the page
     arms the context — and plays nothing. That is not a violation of rule 3:
     rule 3 forbids SOUNDING on hover, focus and keystrokes, and this makes no
     sound at all. Without it the milestone bell could never ring, because the
     ceremony fires after an async re-read of the ledger, long outside the task
     that the athlete's click started. */
  const shouldArm = state.enabled && !state.ready && state.status !== 'unavailable';
  useEffect(() => {
    if (!shouldArm || typeof window === 'undefined') {
      return;
    }

    if (gymTv) void startUnpressed().catch(() => {});

    let cancelled = false;
    const onGesture = (event: Event) => {
      // A press on a sound switch is that switch's to answer, at its click. Started here first, the
      // click that follows (a space bar's comes on key up) would read "on" and turn it off.
      if (event.target instanceof Element && event.target.closest('[data-sound-switch]')) return;
      if (!cancelled) {
        void arm();
      }
    };
    const options = { capture: true, passive: true } as const;
    window.addEventListener('pointerdown', onGesture, options);
    window.addEventListener('keydown', onGesture, options);

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', onGesture, options);
      window.removeEventListener('keydown', onGesture, options);
    };
  }, [shouldArm, gymTv]);

  const play = useCallback((name: GymVoice) => playGymSound(name), []);
  const setEnabled = useCallback((on: boolean) => setGymSoundEnabled(on), []);

  return {
    enabled: state.enabled,
    ready: state.ready,
    status: state.status,
    play,
    setEnabled,
  };
}
