import type { Metadata } from 'next';

import { OrganizationProfileProvider } from '@/components/OrganizationProfileProvider';
import WallDisplay from '@/components/WallDisplay';
import { getOperatingOrganizationProfileOrNull } from '@/src/server/pilot/organizationProfileStore';

/**
 * /wall -- the gym's television.
 *
 * The name is the object, not the technology. "The wall" is already a noun in
 * this building (words on the wall, the wall of names on the Phase 2 list) and
 * it is what a coach will say out loud: put it up on the wall. /floor-display
 * describes a peripheral; /wall describes a place. It is also short enough to
 * type into a TV browser's address bar with a remote control, which is the
 * actual setup ritual for this route and is not a small consideration when the
 * alternative is thirteen more characters on an on-screen keyboard.
 *
 * There is no session gate here on purpose -- see app/api/pilot/wall/route.ts
 * for why. What the screen shows depends on whether this television has been
 * paired with a code (OD-2026-10-07-008): unpaired, today's classes and a head
 * count from the public read; paired, the full board from
 * GET /api/pilot/tv/session behind the device cookie. components/WallDisplay.tsx
 * makes that choice on every poll.
 */
export async function generateMetadata(): Promise<Metadata> {
  // The gym's legal name, from its stored profile (lane L31); left out if it cannot be read.
  const gym = await getOperatingOrganizationProfileOrNull();
  return {
  title: 'The Wall',
  ...(gym ? { description: `${gym.legalName} — the board on the gym floor.` } : {}),
  // A display, not a document. Nothing here should be indexed, and the names
  // a paired TV shows are gated for the room it is in, not for a search result.
  robots: { index: false, follow: false },
  };
}

export default async function WallPage() {
  // The public board is the operating gym's whoever is signed in here, so its name is too.
  return (
    <OrganizationProfileProvider profile={await getOperatingOrganizationProfileOrNull()}>
      <WallDisplay />
    </OrganizationProfileProvider>
  );
}
