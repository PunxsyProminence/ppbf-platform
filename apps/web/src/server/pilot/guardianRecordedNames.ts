/*
 * The names a gym recorded for its guardians (pilot.parents.full_name), for the
 * People screen of that gym's organization admin, where a guardian whose login
 * gives no name read only "Parent, name not recorded".
 *
 * ONE caller: GET /api/pilot/admin/staff. Kept apart from
 * listOrganizationMembers (staffProvisioning.ts) because the platform staff
 * list reads that too, and the platform account is not given this name.
 */
import { foldForSignIn, isOwnAccountId } from '@/src/shared/coachDisplayName';

import { query } from './db';

/**
 * Account id to recorded name, for each account whose membership of THIS gym
 * is a guardian's. The name and nothing else of the record: no phone, no
 * email, no record id. An account with no record here is absent, and so is one
 * marked deleted (the rule storedStaffNameSql keeps for typed names).
 *
 * Several records on one login: the first by record id, the rule the session
 * bar has (sessionDisplayName.ts, ownNameColumns). When that record holds an
 * email address or the account's own id where the name belongs, there is no
 * name: a sign-in is never shown as one (OD-2026-10-06-025).
 */
export async function listGuardianRecordedNames(organizationId: string): Promise<Map<string, string>> {
  const rows = await query<{ account_id: string; full_name: string }>(
    `select distinct on (om.account_id) om.account_id, p.full_name
     from pilot.organization_memberships om
     join pilot.accounts a on a.account_id = om.account_id and a.deleted_at is null
     join pilot.parents p
       on p.organization_id = om.organization_id and p.account_id = om.account_id
     where om.organization_id = $1 and om.role = 'parent'
     order by om.account_id, p.parent_id asc`,
    [organizationId],
  );
  const names = new Map<string, string>();
  for (const { account_id: accountId, full_name: fullName } of rows) {
    const name = fullName.trim();
    if (!name || foldForSignIn(name).includes('@') || isOwnAccountId(name, accountId)) continue;
    names.set(accountId, name);
  }
  return names;
}
