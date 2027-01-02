import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { createOpaqueToken, hashToken } from '../src/server/pilot/security';
import { appUrl, sql } from './offlineCopy';
import { ending, gymDay, makeAdmin, makeParent, ORG, type AthletePerson, type ParentPerson, type Person } from './people';
import { DESK, type Walk } from './walk';

/* Makers only the office and family jobs need. */

/** A parent as the office's own invite leaves the account. The invite writes auth_provider 'microsoft'
    (staffProvisioning.ts, upsert of the account); makeParent writes 'ppbf_local', and the server ends every
    session of a ppbf_local parent at once (auth.ts, the PIN-policy branch), so such a parent cannot sign in. */
export async function makeFamilyParent(input: { children: readonly AthletePerson[]; first?: string }): Promise<ParentPerson> {
  const parent = await makeParent(input);
  await sql(`update pilot.accounts set auth_provider = 'microsoft' where account_id = $1`, [parent.accountId]);
  return parent;
}

/** An invited parent who has never made a password. */
export async function makeInvitedParent(input: { children: readonly AthletePerson[]; first?: string }): Promise<ParentPerson> {
  const parent = await makeFamilyParent(input);
  await sql('update pilot.accounts set password_hash = null, password_set_at = null where account_id = $1', [parent.accountId]);
  return parent;
}

export interface FamilyRecords {
  readonly classTitle: string;
  readonly note: string;
  readonly goal: string;
}

/** What the gym already holds about a child, as a coach would have left it: a class attended last week, a note
    to the family, a goal and one focus area. Background only: the parent job reads it. */
export async function makeChildRecords(input: { child: AthletePerson; coach: Person; word: string }): Promise<FamilyRecords> {
  const mark = `${input.word} ${ending()}`;
  const classTitle = `Past class ${mark}`;
  const note = `Coach note ${mark}: bring hand wraps.`;
  const goal = `Goal ${mark}`;
  const classId = `walk-class-${ending()}${ending()}`;
  const start = new Date(Date.now() - 3 * 86_400_000);
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, classTitle, start, new Date(start.getTime() + 3_600_000), input.coach.accountId],
  );
  await sql(
    `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
     values ($1, $2, $3, $4, 'coach', $5, 'registered')`,
    [ORG, `walk-reg-${ending()}${ending()}`, classId, input.child.athleteId, input.coach.accountId],
  );
  await sql(
    `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, checked_in_at)
     values ($1, $2, $3, $4, 'present', 'coach_override', 'coach', $5, $6)`,
    [ORG, `walk-att-${ending()}${ending()}`, classId, input.child.athleteId, input.coach.accountId, start],
  );
  await sql(
    `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, author_role)
     values ($1, $2, $3, $4, 'parent_message', $5, 'coach')`,
    [ORG, randomUUID(), input.child.athleteId, input.coach.accountId, note],
  );
  await sql(
    `insert into pilot.goals (organization_id, goal_id, athlete_id, title, metric, status, created_at, updated_at)
     values ($1, $2, $3, $4, 'rounds', 'active', now(), now())`,
    [ORG, `walk-goal-${ending()}${ending()}`, input.child.athleteId, goal],
  );
  await sql(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', $5, 'coach_observation')`,
    [`walk-gap-${ending()}${ending()}`, ORG, input.child.athleteId, input.coach.accountId, `Focus ${mark}`],
  );
  return { classTitle, note, goal };
}

/** An admin signed in with Microsoft. The office's account routes (invite, codes, PIN reset, coach cover and
    more) refuse any other kind of session (http.ts, requireMicrosoftAuthenticatedPrincipal), and Microsoft
    sign-in cannot be done here. So this writes what that sign-in would leave: the account's provider and one
    session. Everything after it is the real app. AD1 shows the sign-in page itself. */
export async function signInOfficeAdmin(walk: Walk, first?: string): Promise<{ admin: Person; page: Page }> {
  const admin = await makeAdmin(first);
  await sql(`update pilot.accounts set auth_provider = 'microsoft' where account_id = $1`, [admin.accountId]);
  const token = createOpaqueToken();
  await sql(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '1 hour', 'microsoft')`,
    [hashToken(token), admin.accountId, ORG],
  );
  const page = await walk.openWindow('office', DESK);
  await page.context().addCookies([{ name: 'ppbf_pilot_session', value: token, url: appUrl() }]);
  walk.note('the admin is signed in by a session written for the walk: Microsoft sign-in cannot be done here');
  return { admin, page };
}

/** A concern already waiting in the escalation queue, as the system would have filed it. */
export async function makeEscalation(athlete: AthletePerson): Promise<{ id: string; reason: string }> {
  const id = randomUUID();
  const reason = `Walk concern ${ending()}: said the gym floor felt unsafe.`;
  await sql(
    `insert into pilot.safety_escalations (organization_id, escalation_id, source_type, athlete_id, severity, reason, escalated_to_role, triggered_by, status)
     values ($1, $2, 'athlete_voice', $3, 'high', $4, 'organization_admin', 'system', 'open')`,
    [ORG, id, athlete.athleteId, reason],
  );
  return { id, reason };
}

/** A SHADOW exchange already waiting for a person to look at it. No AI model runs in the offline copy. */
export async function makeShadowReview(athlete: AthletePerson): Promise<{ id: string; summary: string }> {
  const id = randomUUID();
  const summary = `Walk review ${ending()}: flagged for a person to read.`;
  await sql(
    `insert into pilot.shadow_human_review_queue (review_id, organization_id, account_id, category, severity, summary)
     values ($1, $2, $3, 'safeguarding_disclosure', 'high', $4)`,
    [id, ORG, athlete.accountId, summary],
  );
  return { id, summary };
}

/** A class today that a person can still register for. (makeClassToday in people.ts writes a status the
    database refuses, 'scheduled'; the allowed ones are open, full and cancelled.) */
export async function makeOpenClassToday(coach: Person): Promise<{ classId: string; title: string }> {
  const start = new Date(Date.now() + 2 * 60_000);
  const end = new Date(start.getTime() + 10 * 60_000);
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
  if (day(start) !== gymDay() || day(end) !== gymDay()) {
    throw new Error('Too close to midnight in the gym (US Eastern) to make a class today. Run the walk at another hour.');
  }
  const classId = `walk-class-${ending()}${ending()}`;
  const title = `Family class ${ending()}`;
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, title, start, end, coach.accountId],
  );
  return { classId, title };
}
