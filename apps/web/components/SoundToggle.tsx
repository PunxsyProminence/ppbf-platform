'use client';

/**
 * THE SWITCH.
 *
 * Sound is off on anyone's own device until they ask for it, and asking has to
 * happen inside a click — no browser starts audio otherwise. So the opt-in is
 * a button, and the button is the gesture. A marked gym tablet starts with
 * sound on (useGymSound.ts), and this is where it is turned off.
 *
 * WHERE IT LIVES. On the session bar, beside the other quiet controls: it is
 * on every signed-in surface, so anyone who wants it can find it, and it says
 * one short thing rather than advertising itself. It is deliberately NOT on the
 * check-in screen, where a control that appears next to a reward reads as a
 * prompt to turn it on.
 *
 * IT DOES NOT LIE. Four states, not two. "Asked for" and "working" are
 * different facts: a browser that refuses to start audio gets "No audio", not
 * an on switch that does nothing, and a page that has not been touched since
 * reload says "waiting" rather than claiming to be live.
 *
 * LAW 3. Every state carries a glyph AND a word. Nothing here is legible only
 * by colour, and the pressed state is on the element for a screen reader too.
 *
 * WHAT IT COSTS TO LEAVE OFF: nothing. Every sound in this app sits beside a
 * visible change that already carries the whole message, which is what the
 * label says.
 */

import { useRef } from 'react';

import useGymSound, { type GymSoundStatus } from './useGymSound';
import { CONTROL_QUIET } from './sessionBarControls';

interface Face {
  readonly glyph: string;
  readonly label: string;
  readonly title: string;
}

const FACES: Record<GymSoundStatus, Face> = {
  off: {
    glyph: '○',
    label: 'Sound off',
    title:
      'Sound is off. Turn it on and you hear a mark, a save and the bell as each one goes through. '
      + 'Nothing on screen needs sound to be understood, and the gym floor is loud — leaving this off costs you nothing.',
  },
  arming: {
    glyph: '◐',
    label: 'Sound waiting',
    title:
      'Sound is on, but your browser will not start audio until you touch the page. '
      + 'It goes live on your next tap or key press.',
  },
  on: {
    glyph: '◉',
    label: 'Sound on',
    title: 'Sound is on. You hear a mark, a save and the bell as each one goes through.',
  },
  unavailable: {
    glyph: '✕',
    label: 'No audio',
    title:
      'This browser would not start audio, so sound stays off here. '
      + 'Everything the sound would have confirmed is already on the screen.',
  },
};

/* Muting the gym is a preference, and a preference is the quietest thing on
   the bar. This used to compose `.btn btn--ghost` and restate the size as
   text-[length:var(--t-xs)]; ppbf.css is unlayered, so `.btn`'s 15px Alfa Slab
   One won and the mute button spoke in the display voice on every route. It
   now shares the bar's control geometry, which composes no unlayered class --
   see sessionBarControls.ts. */
const CONTROL = `${CONTROL_QUIET} gap-[var(--s2)]`;

export default function SoundToggle() {
  const { enabled, status, setEnabled, play } = useGymSound();
  const face = FACES[status];
  // What this press means, decided as it begins: the hook starts a waiting device's audio on the
  // same press, and the click that follows must not then read "on" and turn it off (WallDisplay's
  // switch does the same).
  const turnOn = useRef<boolean | null>(null);

  async function toggle() {
    // Inside the click, which is what makes it a user gesture.
    const on = turnOn.current ?? (status === 'arming' || !enabled);
    turnOn.current = null;
    const live = await setEnabled(on);
    // The one sound that is its own confirmation: a latch engaging, so the
    // listener hears immediately that audio actually works. The label flipping
    // beside it carries the same message on its own.
    if (live) {
      play('latch');
    }
  }

  return (
    <button
      type="button"
      onPointerDown={() => { turnOn.current = status === 'arming' || !enabled; }}
      onClick={() => { void toggle(); }}
      aria-pressed={enabled}
      title={face.title}
      className={CONTROL}
    >
      <span aria-hidden="true">{face.glyph}</span>
      <span>{face.label}</span>
    </button>
  );
}
