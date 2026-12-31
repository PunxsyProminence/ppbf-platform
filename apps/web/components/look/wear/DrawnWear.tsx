'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { roomOf } from '../roomOf';
import { type Drawn, makeEasel } from './easel';
import { landed } from './marks';
import { ground } from './rules';
import { stamp } from './stamp';

const NOTHING: Drawn = [];

/**
 * Hangs the marks that have landed: the wall's own layer, and what is laid on sheets,
 * buttons, leather, posts and ropes. The pictures come one after another, as they are done
 * (easel.ts). After that only what the page itself puts on the screen is looked at, to say how
 * it is worn (stamp.ts).
 */
export default function DrawnWear({ share, pathname }: { readonly share: number; readonly pathname: string | null }) {
  const room = roomOf(pathname);
  const [easel] = useState(makeEasel);
  const drawn = useSyncExternalStore(easel.subscribe, easel.drawn, () => NOTHING);
  const says = useMemo(() => ground(share, room === 'cabinet'), [share, room]);
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => easel.stop, [easel]);
  useEffect(() => { easel.turn(share, room); }, [easel, share, room]);
  useEffect(() => {
    const page = layer.current?.closest<HTMLElement>('[data-room]');
    return page ? stamp(page, room, easel.need) : undefined;
  }, [easel, room]);
  return (
    <>
      <style>{says}</style>
      {drawn.map(([mark, picture]) => <style key={mark}>{picture}</style>)}
      <div ref={layer} className="wear-wall" data-landed={landed(share)} aria-hidden="true" />
    </>
  );
}
