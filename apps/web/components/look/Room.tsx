import type { ReactNode } from 'react';

import kit from './Room.module.css';

/**
 * A ROOM REBUILT IN THE NEW LOOK: its wall, and its own <main>, which tells
 * house-look.css to leave the page alone.
 *
 * To rebuild a page: draw the new layout as a component of its own around
 * <Room>, with a stylesheet of its own; pick between it and the old page with
 * useRoomLook(room), or with <RoomSwitch> when the page is a server component;
 * put <WayBack> in it. The old page stays whole. The room's name is already in
 * looks.ts, where 'old' keeps it from everybody who has not asked to try it.
 *
 * LOOK ONLY. The page keeps every read, action, refusal and guard, and hands the
 * room what it already renders. app/coach/drills/DrillCabinet.tsx is the first.
 */
export default function Room({ className, wallClassName, children }: {
  readonly className?: string;
  /** For what the wall itself carries, like the cabinet's red posts. Another wall is --room-wall, in the room's sheet. */
  readonly wallClassName?: string;
  readonly children: ReactNode;
}) {
  return (
    <main className={`${kit.room} ${className ?? ''}`} data-look="new">
      <div className={`${kit.wall} ${wallClassName ?? ''}`} aria-hidden="true" />
      <div className={kit.inside}>{children}</div>
    </main>
  );
}

/** Every room has one. A link, not a switch: the page loads again in the old look, like leaving it any other way. */
export function WayBack({ className }: { readonly className?: string }) {
  return <a className={`${kit.plain} ${kit.back} ${className ?? ''}`} href="?look=old">Use the old look</a>;
}
