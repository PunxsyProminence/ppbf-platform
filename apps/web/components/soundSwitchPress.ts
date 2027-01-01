import { type KeyboardEvent, useRef } from 'react';

/**
 * ONE PRESS OF A SOUND SWITCH, for the top bar's and the gym TV's. It means what the switch said when the press
 * BEGAN: audio can start while the button is held (a TV starts by itself where its browser allows it), and a press
 * made on "waiting" must not end by turning that sound off.
 *
 * data-sound-switch keeps useGymSound's first-press listener off this press. A press that is dropped is forgotten, so
 * it never decides a later one; a click that no press began (some remotes) goes by what the switch says then.
 */
export function useSoundSwitchPress(turnsOn: boolean, press: (on: boolean) => void) {
  const begun = useRef<boolean | null>(null);
  const begin = () => { begun.current = turnsOn; };
  const drop = () => { begun.current = null; };
  return {
    'data-sound-switch': '',
    onPointerDown: begin,
    onKeyDown: (event: KeyboardEvent) => {
      if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) begin();
    },
    onPointerCancel: drop,
    // Not pointerleave: a finger "leaves" as it lifts, before its click. Only a mouse leaves by moving off.
    onMouseLeave: drop,
    onBlur: drop,
    onClick: () => {
      const on = begun.current ?? turnsOn;
      drop();
      press(on);
    },
  };
}
