'use client';

import type { ReactNode } from 'react';

import { useRoomLook } from '@/components/look/roomLook';

import s from './BoardRoom.module.css';

/**
 * What the Board Hub's parts stand in. In the new look (issue #3131) it is the board room, and BoardRoom.module.css
 * dresses the same parts from here; in the old one it is the plain column it was. The page and its panels are the same
 * either way, and so is the printed report: the sheet is for the screen alone.
 */
export default function BoardRoomFrame({ children }: { readonly children: ReactNode }) {
  const newLook = useRoomLook('boardRoom') === 'new';
  const column = 'mx-auto flex min-h-screen w-full max-w-7xl flex-col px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]';
  return <div id={newLook ? s.boardroom : undefined} className={newLook ? `${column} ${s.room}` : column}>{children}</div>;
}
