import type { ReactNode } from 'react';

import KioskSurface from '@/components/KioskSurface';

/* A coach door beside Stopped Coming and Passbook Gaps (lane BARRIER-1b): 55px controls and the kiosk
   type floor, as they have. kioskTapFloor.test.tsx holds the list of pages that must carry this. */
export default function BarriersAndAttendanceLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <KioskSurface>{children}</KioskSurface>;
}
