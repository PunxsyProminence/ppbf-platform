import type { Metadata } from 'next';

import RoleSessionGate from '@/components/RoleSessionGate';
import WallOfNames from '@/components/WallOfNames';
import { getOperatingOrganizationProfileOrNull } from '@/src/server/pilot/organizationProfileStore';

/**
 * /names -- the Wall of Names.
 *
 * The route is the object, like /wall is. "The names" is what a coach says out
 * loud, and it is short enough to type.
 *
 * BEHIND A SESSION, which /wall deliberately is not. The television has no
 * keyboard and is bolted to a wall in one room; this is a page on the open
 * internet, so it takes the stricter option. Members only: athlete, parent,
 * coach and gym admin, the same list the route enforces -- see
 * app/api/pilot/wall-of-names/route.ts. Any other role is sent to its own home
 * when the page opens, rather than shown a wall that "did not load".
 */
export async function generateMetadata(): Promise<Metadata> {
  // The gym's legal name, from its stored profile (lane L31); left out if it cannot be read.
  const gym = await getOperatingOrganizationProfileOrNull();
  return {
  title: 'The Wall of Names',
  ...(gym ? { description: `Everyone who has come through ${gym.legalName}.` } : {}),
  // A record for the people in this gym, not a document for a search engine.
  robots: { index: false, follow: false },
  };
}

export default function WallOfNamesPage() {
  return (
    <RoleSessionGate
      allowedRoles={[
        'athlete',
        'coach',
        'parent',
        'admin',
      ]}
    >
      <WallOfNames />
    </RoleSessionGate>
  );
}
