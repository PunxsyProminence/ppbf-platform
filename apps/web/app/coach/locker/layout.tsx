import type { ReactNode } from 'react';

import KioskSurface from '@/components/KioskSurface';

/* A gym-floor page (the coach's view of an athlete's Locker, a Gym Floor door; lane FLOORCARD,
   FC-1c): 55px controls and the kiosk type floor, as Mental Skills and
   Recognition are. kioskTapFloor.test.tsx holds the list of pages that must
   carry this. */
export default function CoachEarnedLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <KioskSurface>{children}</KioskSurface>;
}
