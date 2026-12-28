'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

import { isLookAsked, LOOK_FOR_EVERYBODY, LOOK_KEY, type LookAsked, lookOf, type LookRoom, type RoomLook } from './looks';

/**
 * Which look a room wears: the new one, or the old one beside it.
 *
 * WHAT EVERYBODY SEES IS LOOK_FOR_EVERYBODY. A device where someone chose the
 * old one, with "Use the old look" at the foot of a page or `?look=old` in the
 * address, keeps that until someone opens a page with `?look=new`. `?look=try`
 * shows that device the rooms that are not on yet, until `?look=new`. Nothing else
 * about the room changes: the same page, the same reads, the same role gate, the
 * same actions.
 *
 * A LOOK IS CHOSEN WHEN THE PAGE LOADS AND NEVER CHANGES UNDER SOMEBODY. The two
 * looks draw the same forms and refusals in different places, so switching a
 * page in use would throw away what was typed and hide what the server said.
 */
export { LOOK_FOR_EVERYBODY, type LookRoom, type RoomLook } from './looks';

function askedInAddress(): LookAsked | null {
  const asked = new URLSearchParams(window.location.search).get('look');
  return isLookAsked(asked) ? asked : null;
}

function lookHere(room: LookRoom): RoomLook {
  if (typeof window === 'undefined') return LOOK_FOR_EVERYBODY[room];
  const asked = askedInAddress();
  if (asked) return lookOf(room, asked);
  try {
    const kept = window.localStorage.getItem(LOOK_KEY);
    if (isLookAsked(kept)) return lookOf(room, kept);
  } catch {
    // Blocked in private mode and in some embedded webviews. A look is never worth breaking a page over.
  }
  return LOOK_FOR_EVERYBODY[room];
}

/** Keeps what the address asked for. False when it asked for nothing, or this device cannot keep it. */
function keepWhatWasAsked(): boolean {
  const asked = askedInAddress();
  if (!asked) return false;
  try {
    window.localStorage.setItem(LOOK_KEY, asked);
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes the request out of the address, so that a reload does not ask again and
 * a copied link does not switch somebody else's device.
 */
function forgetTheRequest(): void {
  const address = new URL(window.location.href);
  address.searchParams.delete('look');
  window.history.replaceState(null, '', address);
}

const never = () => () => {};

/** The look `room` wears on this device, for as long as this page is open. */
export function useRoomLook(room: LookRoom): RoomLook {
  const [look] = useState(() => lookHere(room));
  // The server cannot know what a device asked for, so its page wears everybody's
  // look, and the browser takes that page over before it draws its own.
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  useEffect(() => {
    if (!keepWhatWasAsked()) return undefined;
    // Not in this turn: on a first load Next has not taken over the history yet
    // (its effect runs after this one), and a write before it does leaves the
    // browser's Back button dead. A write after it goes through Next's router.
    const later = window.setTimeout(forgetTheRequest, 0);
    return () => window.clearTimeout(later);
  }, []);
  return inBrowser ? look : LOOK_FOR_EVERYBODY[room];
}
