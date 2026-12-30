'use client';

import { useEffect, useMemo, useRef } from 'react';

import { roomOf } from '../roomOf';
import { beside, buttons, post, rope, sheets, wall } from './compose';
import { landed } from './marks';
import { rules } from './rules';
import { stamp } from './stamp';

/**
 * Draws the marks that have landed: the wall's own layer, and what is laid on sheets,
 * buttons, leather, posts and ropes. Worked out once for a room and a share; after that
 * only what the page itself puts on the screen is looked at, to say how it is worn (stamp.ts).
 */
export default function DrawnWear({ share, pathname }: { readonly share: number; readonly pathname: string | null }) {
  const room = roomOf(pathname);
  const sheet = useMemo(() => rules({
    share, wall: wall(share, room), sheets: sheets(share, room), buttons: buttons(share, room), beside: beside(share, room),
    ropes: room === 'corner' ? [0, 1, 2].map((one) => rope(share, one)) : undefined,
    post: room === 'cabinet' ? post(share) : undefined,
  }), [share, room]);
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const page = layer.current?.closest<HTMLElement>('[data-room]');
    return page ? stamp(page, room) : undefined;
  }, [room]);
  return (
    <>
      <style>{sheet}</style>
      <div ref={layer} className="wear-wall" data-landed={landed(share)} aria-hidden="true" />
    </>
  );
}
