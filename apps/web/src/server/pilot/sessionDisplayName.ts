/*
 * The signed-in person's OWN name, for the session bar (Jason 2026-12-23: "We
 * should have some where on the screen that designates who is sighned in,
 * perferably name beside role"). It reads one person only: the account on the
 * principal. It names nobody to anybody else and grants nothing.
 */
import { bareTypedStaffName } from '@/src/shared/coachDisplayName';

import type { PilotPrincipal } from './auth';
import { queryOne, sanitizedSqlState } from './db';
import { storedStaffNameSql } from './staffDisplayNameRead';

interface OwnNameRow {
  athlete_name: string | null;
  parent_name: string | null;
  staff_name: string | null;
  login_email: string | null;
}

/**
 * The name the account has (the athlete's or guardian's own record, or the name
 * the gym typed for a staff member), else the account's email, else its sign-in
 * ID, else null.
 *
 * Never throws: this rides the session check every screen depends on, and a
 * name that cannot be read must cost the name, not the session.
 */
export async function readSessionDisplayName(principal: PilotPrincipal): Promise<string | null> {
  try {
    const row = await queryOne<OwnNameRow>(
      `select
         (select full_name from pilot.athletes
           where organization_id = $1 and athlete_id = $3) as athlete_name,
         (select min(full_name) from pilot.parents
           where organization_id = $1 and account_id = $4) as parent_name,
         ${storedStaffNameSql('$1', '$2')} as staff_name,
         (select login_email from pilot.accounts where account_id = $2) as login_email`,
      [
        principal.organizationId,
        principal.accountId,
        // Null unless the session acts in that role, so a coach who is also a
        // guardian is not named from the guardian record.
        principal.role === 'athlete' ? principal.athleteId : null,
        principal.role === 'parent' ? principal.accountId : null,
      ],
    );
    return firstText(
      row?.athlete_name,
      row?.parent_name,
      bareTypedStaffName(row?.staff_name),
      row?.login_email,
      principal.accountId,
    );
  } catch (error) {
    const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    const code = sanitizedSqlState(rawCode);
    console.error({ event: 'pilot-session-display-name-unavailable', ...(code ? { code } : {}) });
    return null;
  }
}

function firstText(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = value?.trim();
    if (text) return text;
  }
  return null;
}
