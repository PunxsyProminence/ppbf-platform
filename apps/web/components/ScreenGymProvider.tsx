'use client';

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import type { OrganizationProfile } from '@/src/shared/organizationProfile';
import { OrganizationProfileProvider } from './OrganizationProfileProvider';
import { getRoleSessionSnapshot, subscribeRoleSession } from './roleSession';

/**
 * The root layout's gym, kept in step with who is signed in.
 *
 * Signing in and out are soft navigations, and Next does not render a layout
 * again on one, so the name chosen for the signed-out sign-in page would stay
 * up for the person who just signed in. When the signed-in state no longer
 * matches what the server rendered, this asks for the layout again
 * (router.refresh keeps what the page holds), and names no gym until it lands.
 * One request per change or page, so a server that cannot answer is not asked
 * in a loop.
 */
export default function ScreenGymProvider({ signedIn, profile, children }: {
  readonly signedIn: boolean;
  readonly profile: OrganizationProfile | null;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const here = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null) !== null;
  const wasHere = useRef(here);
  // Somebody left since the last refresh asked for on a sign-in.
  const left = useRef(false);

  useEffect(() => {
    const justLeft = wasHere.current && !here;
    wasHere.current = here;
    if (justLeft) left.current = true;
    if (!justLeft && !(here && (!signedIn || left.current))) return;
    if (here) left.current = false;
    router.refresh();
  }, [here, signedIn, pathname, router]);

  return <OrganizationProfileProvider profile={here && !signedIn ? null : profile}>{children}</OrganizationProfileProvider>;
}
