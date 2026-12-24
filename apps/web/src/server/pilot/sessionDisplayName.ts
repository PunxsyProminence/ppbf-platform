/*
 * The signed-in person's OWN name, for the session bar (Jason 2026-12-23: "We
 * should have some where on the screen that designates who is sighned in,
 * perferably name beside role"). One person only: the account on the principal.
 *
 * The bar is on shared screens, so it never shows a sign-in email or an account
 * id (OD-2026-10-06-025). A role-word login or typed name names nobody
 * (OD-2026-10-19-008, coachDisplayName.ts).
 */
import { bareTypedStaffName, deriveStaffDisplayName } from '@/src/shared/coachDisplayName';

import type { PilotPrincipal } from './auth';
import { sanitizedSqlState, withSpareTransaction } from './db';
import { storedStaffNameSql } from './staffDisplayNameRead';

interface OwnNameRow {
  athlete_name: string | null;
  parent_name: string | null;
  staff_name: string | null;
  login_email: string | null;
}

// The label may wait this long for a pooled connection, then goes without.
const ACQUIRE_MS = 500;

/** Lower case, split on anything but letters and digits, with a space each side. */
function words(text: string): string {
  return ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
}

/**
 * The person's own athlete or guardian record, else the typed staff name, else
 * the name from the login, else null. Never throws: a name that cannot be read
 * costs the name only.
 */
export async function readSessionDisplayName(principal: PilotPrincipal): Promise<string | null> {
  try {
    const row = await readOwnNameRow(principal);
    const own = words(principal.accountId);
    const names = [
      row?.athlete_name,
      row?.parent_name,
      bareTypedStaffName(row?.staff_name),
      // The role is beside the name, so "coach.dave@" reads "Dave" here.
      bareTypedStaffName(deriveStaffDisplayName(row?.login_email)),
    ].map((value) => value?.trim());
    // Never an email address, and nothing holding the account id (what a PIN
    // sign-in types) as whole words: "ace" hides "Ace" and "Sam (ace)", not "Grace".
    return names.find((name) => name && !name.includes('@') && !words(name).includes(own)) ?? null;
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({ event: 'pilot-session-display-name-unavailable', ...(code ? { code } : {}) });
    return null;
  }
}

function readOwnNameRow(principal: PilotPrincipal): Promise<OwnNameRow | null> {
  return withSpareTransaction(ACQUIRE_MS, async (client) => {
    await client.query("set local lock_timeout = '500ms'");
    await client.query("set local statement_timeout = '1000ms'");
    // Athlete: only through the account's own binding in the session's gym.
    // Guardian with several records: the first by record id.
    const result = await client.query<OwnNameRow>(
      `select
         (select at.full_name from pilot.accounts ac
            join pilot.athletes at
              on at.organization_id = ac.organization_id and at.athlete_id = ac.athlete_id
           where ac.account_id = $2 and ac.organization_id = $1 and ac.athlete_id = $3) as athlete_name,
         (select full_name from pilot.parents
           where organization_id = $1 and account_id = $4
           order by parent_id asc limit 1) as parent_name,
         ${storedStaffNameSql('$1', '$2')} as staff_name,
         (select login_email from pilot.accounts where account_id = $2) as login_email`,
      [
        principal.organizationId,
        principal.accountId,
        // Null unless the session acts in that role, so a coach who is also a
        // guardian or an athlete is not named from that record.
        principal.role === 'athlete' ? principal.athleteId : null,
        principal.role === 'parent' ? principal.accountId : null,
      ],
    );
    return result.rows[0] ?? null;
  });
}
