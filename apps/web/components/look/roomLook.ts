'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Which look a room wears: the one it has today, or the new one beside it.
 *
 * THE OLD LOOK IS WHAT EVERYBODY SEES. A room's new look shows only on a device
 * where someone asked for it, by opening the room with `?look=new` in the
 * address. That device then keeps it until someone asks for the old one back
 * with `?look=old` (the room's "Use the old page" link). Nothing else about the
 * room changes: the same page, the same reads, the same role gate, the same
 * actions. Turning a room over for everybody is LOOK_FOR_EVERYBODY.
 *
 * A LOOK IS CHOSEN WHEN THE PAGE LOADS AND NEVER CHANGES UNDER SOMEBODY. The two
 * looks draw the same forms and refusals in different places, so switching a
 * page in use would throw away what was typed and hide what the server said.
 */
export type RoomLook = 'old' | 'new';

/** The rooms that have a new look, and the look each wears for somebody who never asked. */
export const LOOK_FOR_EVERYBODY = { drills: 'old' } as const satisfies Record<string, RoomLook>;
export type LookRoom = keyof typeof LOOK_FOR_EVERYBODY;

const KEY = 'ppbf.look.';
const isLook = (value: unknown): value is RoomLook => value === 'old' || value === 'new';

function askedInAddress(): RoomLook | null {
  const asked = new URLSearchParams(window.location.search).get('look');
  return isLook(asked) ? asked : null;
}

function lookHere(room: LookRoom): RoomLook {
  if (typeof window === 'undefined') return LOOK_FOR_EVERYBODY[room];
  const asked = askedInAddress();
  if (asked) return asked;
  try {
    const kept = window.localStorage.getItem(KEY + room);
    if (isLook(kept)) return kept;
  } catch {
    // Blocked in private mode and in some embedded webviews. A look is never worth breaking a page over.
  }
  return LOOK_FOR_EVERYBODY[room];
}

/**
 * Keeps what the address asked for, then takes it out of the address, so that a
 * reload does not ask again and a copied link does not switch somebody else's
 * device. If the device cannot keep it, it stays in the address and still works.
 */
function keepWhatWasAsked(room: LookRoom): void {
  const asked = askedInAddress();
  if (!asked) return;
  try {
    window.localStorage.setItem(KEY + room, asked);
  } catch {
    return;
  }
  const address = new URL(window.location.href);
  address.searchParams.delete('look');
  // null, not the current state: Next then learns the new address, and does not put the old one back.
  window.history.replaceState(null, '', address);
}

const never = () => () => {};

/** The look `room` wears on this device, for as long as this page is open. */
export function useRoomLook(room: LookRoom): RoomLook {
  const [look] = useState(() => lookHere(room));
  // The server cannot know what a device asked for, so its page wears everybody's
  // look, and the browser takes that page over before it draws its own.
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  useEffect(() => keepWhatWasAsked(room), [room]);
  return inBrowser ? look : LOOK_FOR_EVERYBODY[room];
}
