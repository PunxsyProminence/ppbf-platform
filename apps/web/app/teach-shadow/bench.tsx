'use client';

import { useEffect, useRef, type ReactNode } from 'react';

import { type LookRoom, useRoomLook } from '@/components/look/roomLook';

import s from './TapeBench.module.css';

/**
 * THE WRAPPING BENCH, the room every Teach Shadow page hangs in (TapeBench.module.css). One page, two drawings: the
 * reads, the actions, the refusals and the words are the same lines in each page, and only what they are drawn on is
 * chosen here. Look and nothing else.
 */
export function useBench(room: LookRoom) {
  const newLook = useRoomLook(room) === 'new';
  /** What a part wears: its classes from before, or the bench's. `paper` is for a part that is a sheet of its own. */
  const lay = (old: string | undefined, bench: string | undefined, paper = false) =>
    newLook ? { className: bench, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  /** A heading's own size in the old look. The bench sizes its own. */
  const sized = (size: string) => (newLook ? undefined : { fontSize: size });
  return { newLook, lay, sized };
}

/** A part only the bench has. In the look from before there is nothing here but what is inside. */
export function Laid({ on, className, paper = false, children }: { readonly on: boolean; readonly className?: string; readonly paper?: boolean; readonly children: ReactNode }) {
  return on ? <div className={className} data-paper={paper || undefined}>{children}</div> : <>{children}</>;
}

/** The page's name, on the length still on the roll. */
export function Pulled({ on, children }: { readonly on: boolean; readonly children: ReactNode }) {
  return <Laid on={on} className={s.pulled} paper>{children}</Laid>;
}

/** For a message that can land off the screen: hang the ref on it, and it is brought into sight when `says` comes on or changes. */
export function useIntoSight<Part extends HTMLElement>(says: string | false) {
  const part = useRef<Part>(null);
  useEffect(() => {
    if (says) part.current?.scrollIntoView?.({ block: 'nearest' });
  }, [says]);
  return part;
}
