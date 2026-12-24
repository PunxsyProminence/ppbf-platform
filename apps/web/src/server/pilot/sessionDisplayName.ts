/*
 * The signed-in person's OWN name, for the session bar (Jason 2026-12-23: "We
 * should have some where on the screen that designates who is sighned in,
 * perferably name beside role"). One person only: the account of the session.
 *
 * The bar is on shared screens, so it never shows a sign-in email or an account
 * id (OD-2026-10-06-025). A role-word login or typed name names nobody
 * (OD-2026-10-19-008, coachDisplayName.ts).
 */
import { bareTypedStaffName, deriveStaffDisplayName } from '@/src/shared/coachDisplayName';

import type { PilotPrincipal } from './auth';
import { storedStaffNameSql } from './staffDisplayNameRead';

export interface OwnNameColumns {
  own_athlete_name?: string | null;
  own_parent_name?: string | null;
  own_staff_name?: string | null;
  own_login_email?: string | null;
}

/*
 * Added to the session lookup itself (auth.ts, readSession) when the bar asks,
 * so the name costs no second connection. `a` is the account, `om` the
 * membership of the session's gym. Nothing is read for a starting PIN.
 * Athlete: only the account's own binding, in the gym that holds it. Guardian
 * with several records: the first by record id.
 */
export function ownNameColumns(): string {
  // Built when asked, not at import: auth.ts is imported everywhere.
  return `,
       (select at.full_name from pilot.athletes at
         where at.organization_id = om.organization_id and at.athlete_id = a.athlete_id
           and om.organization_id = a.organization_id and om.role = 'athlete'
           and a.must_change_pin is not true) as own_athlete_name,
       (select p.full_name from pilot.parents p
         where p.organization_id = om.organization_id and p.account_id = a.account_id
           and om.role = 'parent' and a.must_change_pin is not true
         order by p.parent_id asc limit 1) as own_parent_name,
       case when a.must_change_pin is not true
            then ${storedStaffNameSql('om.organization_id', 'a.account_id')} end as own_staff_name,
       case when a.must_change_pin is not true then a.login_email end as own_login_email`;
}

/** Lower case, split on anything but letters and digits, with a space each side. */
function words(text: string): string {
  return ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
}

/**
 * The person's own athlete or guardian record, else the typed staff name, else
 * the name from the login, else null. Null too unless the session was
 * resolved with the name columns.
 */
export function sessionDisplayName(principal: PilotPrincipal): string | null {
  const row = principal.ownName;
  const own = words(principal.accountId);
  const names = [
    row?.own_athlete_name,
    row?.own_parent_name,
    bareTypedStaffName(row?.own_staff_name),
    // The role is beside the name, so "coach.dave@" reads "Dave" here.
    bareTypedStaffName(deriveStaffDisplayName(row?.own_login_email)),
  ].map((value) => value?.trim());
  // Never an email address, and nothing holding the account id (what a PIN
  // sign-in types) as whole words: "ace" hides "Ace" and "Sam (ace)", not "Grace".
  return names.find((name) => name && !name.includes('@') && !words(name).includes(own)) ?? null;
}
