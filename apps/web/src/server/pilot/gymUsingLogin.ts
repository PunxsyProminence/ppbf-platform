import type { PoolClient } from 'pg';

import type { PilotRole } from './contracts';

// Which other gym uses a login. On its own, so that inviting someone does not
// load what a deletion must know (loginLeavesGym.ts).

export interface GymUsingLogin {
  organization_id: string;
  role: PilotRole;
  /** False for one of its staff that gym switched off. */
  active: boolean;
}

/**
 * Another gym that still uses the login, or null: an active membership, one of
 * its staff it switched off and can switch on again, or a guardian record that
 * names it. The longest-standing membership first; it is
 * the one the login's home moves to (leaveHomeGym).
 */
export async function otherGymUsingLogin(
  client: PoolClient,
  accountId: string,
  organizationId: string,
): Promise<GymUsingLogin | null> {
  const found = await client.query<GymUsingLogin>(
    `select organization_id, role, active_flag as active from (
       select m.organization_id, m.role, 0 as after, m.active_flag, m.created_at
         from pilot.organization_memberships m
        where m.account_id = $1 and m.organization_id <> $2 and (m.active_flag or m.role <> 'parent')
       union all
       select p.organization_id, 'parent', 1, true, p.created_at
         from pilot.parents p
        where p.account_id = $1 and p.organization_id <> $2
     ) as other
     order by after, active_flag desc, created_at, organization_id
     limit 1`,
    [accountId, organizationId],
  );
  return found.rows[0] ?? null;
}
