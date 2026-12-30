'use client';

import { useMemo } from 'react';

import { roomOf } from '../roomOf';
import { boards, buttons, post, rope, sheets, wall } from './compose';
import { landed } from './marks';
import { rules } from './rules';

/**
 * Draws the marks that have landed: the wall's own layer, and what is laid on sheets,
 * buttons, leather, posts and ropes. Worked out once for a room and a share; after that
 * nothing here runs.
 */
export default function DrawnWear({ share, pathname }: { readonly share: number; readonly pathname: string | null }) {
  const room = roomOf(pathname);
  const sheet = useMemo(() => rules({
    share, wall: wall(share, room), sheets: sheets(share, room), buttons: buttons(share, room), boards: boards(share, room),
    ropes: room === 'corner' ? [0, 1, 2].map((one) => rope(share, one)) : undefined,
    post: room === 'cabinet' ? post(share) : undefined,
  }), [share, room]);
  return (
    <>
      <style>{sheet}</style>
      <div className="wear-wall" data-landed={landed(share)} aria-hidden="true" />
    </>
  );
}
