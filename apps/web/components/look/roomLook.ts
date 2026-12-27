'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Which look a room wears: the one it has today, or the new one beside it.
 *
 * THE OLD LOOK IS WHAT EVERYBODY SEES. A room's new look shows only on a device
 * where someone asked for it, by opening the room with `?look=new` in the
 * address. That device then keeps it until someone asks for the old one back
 * (`?look=old`, or the room's own "Use the old page" button). Nothing else about
 * the room changes: the same page, the same reads, the same role gate, the same
 * actions. Turning a room over for everybody is one word in LOOK_FOR_EVERYBODY.
 */
export type RoomLook = 'old' | 'new';

/** The rooms that have a new look, and the look each wears for somebody who never asked. */
export const LOOK_FOR_EVERYBODY = { drills: 'old' } as const satisfies Record<string, RoomLook>;
export type LookRoom = keyof typeof LOOK_FOR_EVERYBODY;

const KEY = 'ppbf.look.';
const listeners = new Set<() => void>();
/** Asked for on this page, for a device whose storage is blocked: the choice still holds until it is closed. */
const asked = new Map<LookRoom, RoomLook>();

const isLook = (value: unknown): value is RoomLook => value === 'old' || value === 'new';

function readLook(room: LookRoom): RoomLook {
  try {
    const kept = globalThis.localStorage?.getItem(KEY + room);
    if (isLook(kept)) return kept;
  } catch {
    // Blocked in private mode and in some embedded webviews. A look is never worth breaking a page over.
  }
  return asked.get(room) ?? LOOK_FOR_EVERYBODY[room];
}

function keepLook(room: LookRoom, look: RoomLook): void {
  asked.set(room, look);
  try {
    globalThis.localStorage?.setItem(KEY + room, look);
  } catch {
    /* same */
  }
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab on this device changed it.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** The look `room` wears here, and the way to change it on this device. */
export function useRoomLook(room: LookRoom): readonly [RoomLook, (look: RoomLook) => void] {
  // The server cannot know what a device asked for, so it answers with everybody's look.
  const look = useSyncExternalStore(subscribe, () => readLook(room), () => LOOK_FOR_EVERYBODY[room]);

  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('look');
    if (isLook(wanted)) keepLook(room, wanted);
  }, [room]);

  return [look, useCallback((next: RoomLook) => keepLook(room, next), [room])];
}
