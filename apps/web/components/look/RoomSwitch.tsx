'use client';

import type { ReactNode } from 'react';

import { type LookRoom, useRoomLook } from './roomLook';

/** The old drawing or the rebuilt one, for a page the server renders: it cannot know what a device chose, so it hands over both. */
export default function RoomSwitch({ room, old, rebuilt }: { readonly room: LookRoom; readonly old: ReactNode; readonly rebuilt: ReactNode }) {
  return useRoomLook(room) === 'new' ? rebuilt : old;
}
