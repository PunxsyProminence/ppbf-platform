'use client';

import { Suspense } from 'react';
import SignInPanel from '@/components/SignInPanel';
import { useRoomLook } from '@/components/look/roomLook';

/* This route is now a thin wrapper around SignInPanel (the shared component
   /public's popover also renders), kept alive as its own address for bookmarks,
   direct links, and anyone redirected here with an ?error= query param -- the
   auth logic itself lives in exactly one place. */
export default function LoginPage() {
  // In the new look the panel draws the whole room (components/SignInRoom.tsx), so nothing is
  // drawn round it. The panel keeps its place in both, so that a device that chose the other
  // look does not start it a second time.
  const old = useRoomLook('signIn') === 'old';
  const ground = `on-canvas min-h-screen${old ? ' ge-bell' : ''}`;
  return (
    <Suspense fallback={<main className={ground} />}>
      {/* ge-bell: Golden Era Visual 001 scope, the old look's. Every material, the
          gym plate, the frame and the title treatment live in scoped CSS under
          .ge-bell (design-system/current/ppbf-golden-era.css), so the auth flow
          inside SignInPanel is untouched and no other surface is affected. */}
      <main className={ground}>
        <div className={old ? 'ge-bell__column mx-auto w-full max-w-[840px] px-[var(--s5)] py-[var(--s7)]' : undefined}>
          <SignInPanel />
        </div>
      </main>
    </Suspense>
  );
}
