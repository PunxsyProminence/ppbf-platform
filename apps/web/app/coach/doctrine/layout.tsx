import type { ReactNode } from 'react';

import KioskSurface from '@/components/KioskSurface';

/* Coach doctrine (lane DOC-1): a coach page beside the Cue Library, with the same
   55px controls and kiosk type floor as its neighbours (Standards, Cue Library).
   kioskTapFloor.test.tsx holds the list of pages that must carry this. */
export default function CoachDoctrineLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <KioskSurface>{children}</KioskSurface>;
}
