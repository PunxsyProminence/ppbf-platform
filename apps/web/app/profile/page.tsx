'use client';

import ProfileSettings from '@/components/ProfileSettings';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import locker from '@/components/ProfileLocker.module.css';
import { useRoomNames } from '@/src/client/roomNames';

/**
 * YOUR PROFILE (titled "Your Corner" until lane AS-8; Jason, OW27-11 A,
 * OD-2026-11-20-001) — the one surface in the platform that belongs to whoever is
 * standing in front of it.
 *
 * Every role is allowed, which is the point: a coach whose face is supposed to
 * appear on their athlete's card needs somewhere to put it, and a guardian is
 * as entitled to a corner as an athlete is. The route reads nothing but the
 * caller's own record, so the allowed list is genuinely the whole membership
 * rather than a gate that has been left open.
 *
 * Ink ground rather than canvas: this is one screen shared by every role, and
 * roleGround derives the ground from the audience -- a list containing 'parent'
 * AND 'coach' is not a family surface. The corner tokens are restated for both
 * grounds anyway, so the page is correct either way.
 */
export default function ProfilePage() {
  // The page's title and its door's label read one name, the gym's word for
  // this card (lane W4-9, RN-3; OW27-15; OD-2026-10-17-001 item 1).
  const names = useRoomNames();
  const newLook = useRoomLook('myProfile') === 'new';
  const title = names.name('card:your-profile');
  return (
    <RoleStandaloneView
      roleLabel={title}
      routeLabel="/profile"
      // No route chip (lane AS-8, ATH-26): the address is not a title. This is
      // every role's page, so every role loses the chip here.
      showRouteLabel={false}
      allowedRoles={['athlete', 'coach', 'parent', 'admin', 'staff', 'volunteer']}
      room="office"
      breadcrumbs={[{ label: title }]}
    >
      <div className={newLook ? locker.page : 'mx-auto w-full max-w-[987px] px-[var(--s5)] py-[var(--s6)]'}>
        <ProfileSettings />
      </div>
    </RoleStandaloneView>
  );
}
