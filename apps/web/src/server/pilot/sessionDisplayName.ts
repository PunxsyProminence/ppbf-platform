/*
 * The signed-in person's OWN name, for the session bar (Jason 2026-12-23: "We
 * should have some where on the screen that designates who is sighned in,
 * perferably name beside role"). It reads one person only: the account on the
 * principal. It names nobody to anybody else and grants nothing.
 *
 * The bar is on shared screens, so it never shows a sign-in email or an account
 * id (OD-2026-10-06-025: "Show coach name, hide ID").
 */
import { bareTypedStaffName, deriveStaffDisplayName } from '@/src/shared/coachDisplayName';

import type { PilotPrincipal } from './auth';
import { sanitizedSqlState, withDeadlineTransaction } from './db';
import { storedStaffNameSql } from './staffDisplayNameRead';

interface OwnNameRow {
  athlete_name: string | null;
  parent_name: string | null;
  staff_name: string | null;
  login_email: string | null;
}

/*
 * The session check runs on every gated screen, so the name may cost it very
 * little. Same `set local` pattern as appNotes.ts (which allows 2s and 5s for a
 * write); shorter here, because this is four single-person lookups and nobody
 * should wait on a label. The deadline also covers what the two settings do
 * not: waiting for a pooled connection (db.ts, withDeadlineTransaction).
 */
const LOCK_TIMEOUT_MS = 500;
const STATEMENT_TIMEOUT_MS = 1000;
export const OWN_NAME_DEADLINE_MS = 1500;

/**
 * The name on the person's own athlete or guardian record, else the name the
 * gym typed for a staff member, else the name other screens build from the
 * login, else null (the bar then shows the role alone). Any of these that is
 * an email address or the account id is passed over.
 *
 * Never throws and never waits past OWN_NAME_DEADLINE_MS: this rides the
 * session check every screen depends on, and a name that cannot be read must
 * cost the name, not the session.
 */
export async function readSessionDisplayName(principal: PilotPrincipal): Promise<string | null> {
  try {
    const row = await readOwnNameRow(principal);
    return firstName(
      principal.accountId,
      row?.athlete_name,
      row?.parent_name,
      bareTypedStaffName(row?.staff_name),
      // The role is beside the name, so "coach.dave@" reads "Dave" here.
      bareTypedStaffName(deriveStaffDisplayName(row?.login_email)),
    );
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({ event: 'pilot-session-display-name-unavailable', ...(code ? { code } : {}) });
    return null;
  }
}

function readOwnNameRow(principal: PilotPrincipal): Promise<OwnNameRow | null> {
  return withDeadlineTransaction(OWN_NAME_DEADLINE_MS, async (client) => {
    await client.query(`set local lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);
    await client.query(`set local statement_timeout = '${STATEMENT_TIMEOUT_MS}ms'`);
    // Athlete: only through the account's own binding (pilot.accounts
    // athlete_id in its own gym, as auth.ts reads it), so a session scoped to
    // another gym with the same athlete id names nobody. Guardian with several
    // records: the first by record id, sign-up's default (staffProvisioning.ts
    // instead takes one already linked to the athlete being invited).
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

/** The first that is a name: not blank, not email-shaped, not the account id. */
function firstName(accountId: string, ...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = value?.trim();
    if (text && !text.includes('@') && text.toLowerCase() !== accountId.trim().toLowerCase()) return text;
  }
  return null;
}
