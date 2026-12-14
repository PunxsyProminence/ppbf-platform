import type { ReactNode } from 'react';

import KioskSurface from '@/components/KioskSurface';

/* A gym-floor page (Practice to Live, a Gym Floor door beside the Transfer Check):
   55px controls and the kiosk type floor, as the Transfer Check is (lane PRESS-1b).
   kioskTapFloor.test.tsx holds the list of pages that must carry this. */
export default function PressureContactStepsLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <KioskSurface>{children}</KioskSurface>;
}
