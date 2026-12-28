'use client';

import { Suspense } from 'react';
import SignInPanel from '@/components/SignInPanel';
import { useRoomLook } from '@/components/look/roomLook';

/* This route is now a thin wrapper around SignInPanel (the shared component
   /public's popover also renders), kept alive as its own address for bookmarks,
   direct links, and anyone redirected here with an ?error= query param -- the
   auth logic itself lives in exactly one place. */
export default function LoginPage() {
  // In the new look the panel draws the whole room (components/SignInRoom.tsx), so nothing stands round it.
  if (useRoomLook('signIn') === 'new') {
    return (
      <Suspense fallback={<main className="on-canvas min-h-screen" />}>
        <main className="on-canvas min-h-screen">
          <SignInPanel />
        </main>
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<main className="on-canvas min-h-screen ge-bell" />}>
      {/* ge-bell: Golden Era Visual 001 scope. The only functional change on
          this route is this class name -- every material, the gym plate, the
          frame and the title treatment live in scoped CSS under .ge-bell
          (design-system/current/ppbf-golden-era.css), so the auth flow inside
          SignInPanel is untouched and no other surface is affected. */}
      <main className="on-canvas min-h-screen ge-bell">
        <div className="ge-bell__column mx-auto w-full max-w-[840px] px-[var(--s5)] py-[var(--s7)]">
          <SignInPanel />
        </div>
      </main>
    </Suspense>
  );
}
