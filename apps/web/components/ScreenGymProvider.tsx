'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import { apiBase } from '@/lib/apiBase';
import type { OrganizationProfile } from '@/src/shared/organizationProfile';
import { OrganizationProfileProvider } from './OrganizationProfileProvider';
import { getRoleSessionSnapshot, subscribeRoleSession } from './roleSession';

/**
 * The root layout's gym, kept in step with who is signed in.
 *
 * Signing in is a soft navigation, and Next does not render a layout again on
 * one, so the name chosen for the signed-out sign-in page would stay up for the
 * person who just signed in. They see no gym's name until their own is read.
 * It is read on its own (GET auth/screen-gym) and not by router.refresh():
 * that throws the page they have begun to read back to its top. One read per
 * page until it is answered, so a server that cannot answer is not asked in a
 * loop.
 *
 * Signing out does ask for the layout again. That page is being left anyway,
 * and what comes back is the signed-out name.
 */
export default function ScreenGymProvider({ signedIn, profile, children }: {
  readonly signedIn: boolean;
  readonly profile: OrganizationProfile | null;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const here = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null) !== null;
  // How many people have left this tab since the page was loaded: what the
  // layout rendered for one of them is not the next one's.
  const [tab, setTab] = useState({ here, left: 0 });
  if (tab.here !== here) setTab({ here, left: tab.left + (here ? 0 : 1) });
  const [own, setOwn] = useState<{ left: number; profile: OrganizationProfile | null } | null>(null);

  const rendered = signedIn && tab.left === 0;
  const read = own?.left === tab.left ? own : null;
  const ask = here && !rendered && !read;

  useEffect(() => {
    if (tab.left > 0 && !tab.here) router.refresh();
  }, [tab, router]);

  useEffect(() => {
    if (!ask) return;
    const asking = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/screen-gym`, { credentials: 'include', cache: 'no-store', signal: asking.signal });
        if (!response.ok) return;
        const answer = (await response.json()) as { profile?: OrganizationProfile | null };
        if (!asking.signal.aborted) setOwn({ left: tab.left, profile: answer.profile ?? null });
      } catch {
        // No name for now; the next page asks again.
      }
    })();
    return () => asking.abort();
  }, [ask, tab.left, pathname]);

  let shown = profile;
  if (here && !rendered) shown = read?.profile ?? null;
  // Signed out, with the last person's layout still up.
  if (!here && signedIn && tab.left > 0) shown = null;
  return <OrganizationProfileProvider profile={shown}>{children}</OrganizationProfileProvider>;
}
