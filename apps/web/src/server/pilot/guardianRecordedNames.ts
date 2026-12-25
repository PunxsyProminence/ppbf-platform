/*
 * The names a gym recorded for its guardians (pilot.parents.full_name), for the
 * People screen of that gym's organization admin, where a guardian whose login
 * gives no name read only "Parent, name not recorded".
 *
 * ONE caller: GET /api/pilot/admin/staff. Kept apart from
 * listOrganizationMembers (staffProvisioning.ts) because the platform staff
 * list reads that too, and the platform account is not given this name.
 */
import { foldForSignIn } from '@/src/shared/coachDisplayName';

import { query } from './db';

/** Folded, split on anything but letters and digits, with a space each side (sessionDisplayName.ts, words). */
function words(text: string): string {
  return ` ${foldForSignIn(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
}

/**
 * Words that name nobody. Intake once stored "Guardian" when it was given no
 * name (intake.ts, upsertGuardian), so a name made only of these is a filler,
 * not a name the gym recorded: the rule ROLE_WORDS has for a login
 * (coachDisplayName.ts; OD-2026-10-19-008).
 */
const GUARDIAN_ROLE_WORDS: ReadonlySet<string> = new Set(['guardian', 'parent']);

function isRoleWordOnly(name: string): boolean {
  return words(name).trim().split(' ').every((word) => GUARDIAN_ROLE_WORDS.has(word));
}

/**
 * Account id to recorded name, for each account whose membership of THIS gym
 * is a guardian's. The name and nothing else of the record: no phone, no
 * email, no record id. An account with no record here is absent, and so is one
 * marked deleted (the rule storedStaffNameSql keeps for typed names).
 *
 * Several records on one login: the first by record id, the rule the session
 * bar has (sessionDisplayName.ts, ownNameColumns). When that record holds an
 * email address, the account's own id anywhere in it as whole words, or only a
 * role word, there is no name, and the next record is not read instead: a
 * sign-in is never shown as a name (OD-2026-10-06-025).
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
    if (!name || foldForSignIn(name).includes('@') || words(name).includes(words(accountId)) || isRoleWordOnly(name)) continue;
    names.set(accountId, name);
  }
  return names;
}
