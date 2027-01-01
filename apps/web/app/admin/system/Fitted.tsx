'use client';

import { type ComponentPropsWithoutRef, type CSSProperties, useEffect, useRef } from 'react';

import { useRoomLook } from '@/components/look/roomLook';

/** What a table's parts are, for a browser that forgets it when they are laid out as anything but a table. */
const ROLES = { table: 'table', 'thead, tbody': 'rowgroup', tr: 'row', th: 'columnheader', td: 'cell' };

type Tag = 'div' | 'section' | 'h2' | 'h3';
type Props<T extends Tag> = Omit<ComponentPropsWithoutRef<T>, 'className' | 'style'> & {
  readonly as: T;
  /** Its classes and lettering in the old look, and its class in the new one. */
  readonly old: string;
  readonly oldStyle?: CSSProperties;
  readonly rebuilt: string;
  /** A sheet of the room's own: dark ink on it. */
  readonly paper?: boolean;
};

/**
 * One part of a page the server renders, in the look this device wears. The page is sent once: <RoomSwitch> would send
 * its several hundred rows twice.
 */
export default function Fitted<T extends Tag>({ as, old, oldStyle, rebuilt, paper, ...rest }: Props<T>) {
  const Part = as as 'div';
  const newLook = useRoomLook('boilerRoom') === 'new';
  const ref = useRef<HTMLDivElement>(null);
  // After every drawing: the rows are the server's, and new ones come with a refresh.
  useEffect(() => {
    if (!newLook || as !== 'section') return;
    for (const [part, role] of Object.entries(ROLES)) ref.current?.querySelectorAll(part).forEach((one) => one.setAttribute('role', role));
  });
  return <Part ref={ref} {...(rest as ComponentPropsWithoutRef<'div'>)} {...(newLook ? { className: rebuilt, ...(paper ? { 'data-paper': true } : {}) } : { className: old, style: oldStyle })} />;
}
