import { randomBytes } from 'node:crypto';
import { createOpaqueToken, hashPassword, hashPin, hashToken } from '../src/server/pilot/security';
import { sql } from './offlineCopy';

/* Made-up people and records, written straight into the offline copy's own database.

   Each job makes the people it needs, with a new ending on every name, so no job waits for another one and a
   second try starts clean. What the job is ABOUT is never written here: it is done on the screens. */

export const ORG = 'ppbf-offline-demo';
export const PIN = '246810';
export const PASSWORD = 'made up walk password 7';

export type Role = 'athlete' | 'coach' | 'parent' | 'staff' | 'volunteer' | 'organization_admin' | 'platform_owner';

export interface Person {
  readonly accountId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

export interface AthletePerson extends Person {
  readonly role: 'athlete';
  readonly athleteId: string;
  readonly minor: boolean;
}

export interface ParentPerson extends Person {
  readonly role: 'parent';
  readonly parentId: string;
}

export const ending = () => randomBytes(3).toString('hex');

/** The gym's calendar day (America/New_York), as YYYY-MM-DD, `days` from today. */
export function gymDay(days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + days * 86_400_000));
}

const birthday = (age: number) => `${Number(gymDay().slice(0, 4)) - age}-01-01`;

let pinHash: Promise<string> | null = null;
let passwordHash: Promise<string> | null = null;

async function account(role: Role, label: string, over: { athleteId?: string; pin?: boolean; password?: boolean } = {}): Promise<Person> {
  const accountId = `walk-${role.replace('_', '-')}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const email = `${accountId}@offline.invalid`;
  pinHash ??= hashPin(PIN);
  passwordHash ??= hashPassword(PASSWORD);
  await sql(
    `insert into pilot.accounts (account_id, login_email, auth_provider, role, organization_id, is_platform_owner, athlete_id, pin_hash, password_hash, password_set_at, active_flag)
     values ($1, $2, 'ppbf_local', $3, $4, $5, $6, $7, $8, case when $8::text is null then null else now() end, true)`,
    [accountId, email, role, ORG, role === 'platform_owner', over.athleteId ?? null, over.pin === false ? null : await pinHash, over.password ? await passwordHash : null],
  );
  await sql('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [accountId, ORG, role]);
  return { accountId, name: label, email, role };
}

/** A coach, or an admin: both may sign in with a PIN in the offline copy only. */
export const makeCoach = (first = 'Coach Casey') => account('coach', `${first} ${ending()}`);
export const makeAdmin = (first = 'Office Olive') => account('organization_admin', `${first} ${ending()}`);

/** An athlete with a login. `minor` is 14, otherwise 30. */
export async function makeAthlete(input: { coach: Person; minor?: boolean; first?: string }): Promise<AthletePerson> {
  const minor = input.minor ?? false;
  const name = `${input.first ?? (minor ? 'Young Yara' : 'Adult Alex')} ${ending()}`;
  const athleteId = `walk-${name.toLowerCase().replace(/ /g, '-')}`;
  const person = await account('athlete', name, { athleteId });
  await sql(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, $4, 'demo', 'active', 'Made-up contact, do not use', true, $5, now(), now())`,
    [ORG, athleteId, name, birthday(minor ? 14 : 30), input.coach.accountId],
  );
  return { ...person, role: 'athlete', athleteId, minor };
}

/** A parent who already has a password and is linked to these children. */
export async function makeParent(input: { children: readonly AthletePerson[]; first?: string }): Promise<ParentPerson> {
  const name = `${input.first ?? 'Parent Pat'} ${ending()}`;
  const person = await account('parent', name, { pin: false, password: true });
  const parentId = `walk-${name.toLowerCase().replace(/ /g, '-')}`;
  await sql('insert into pilot.parents (organization_id, parent_id, account_id, full_name, email) values ($1, $2, $3, $4, $5)', [ORG, parentId, person.accountId, name, person.email]);
  for (const child of input.children) {
    await sql(
      `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, $2, $3, 'parent')`,
      [ORG, parentId, child.athleteId],
    );
  }
  return { ...person, role: 'parent', parentId };
}

export interface GymClass {
  readonly classId: string;
  readonly title: string;
}

/** A class today. Registering and "I'm here" are left to the screens. */
export async function makeClassToday(input: { coach: Person; startsInMinutes?: number; minutes?: number; title?: string }): Promise<GymClass> {
  const start = new Date(Date.now() + (input.startsInMinutes ?? 10) * 60_000);
  const end = new Date(start.getTime() + (input.minutes ?? 60) * 60_000);
  const day = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
  if (day(start) !== gymDay() || day(end) !== gymDay()) {
    throw new Error('Too close to midnight in the gym (US Eastern) to make a class today. Run the walk at another hour.');
  }
  const title = `${input.title ?? 'Walk class'} ${ending()}`;
  const classId = `walk-class-${ending()}${ending()}`;
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'scheduled')`,
    [ORG, classId, title, start, end, input.coach.accountId],
  );
  return { classId, title };
}

export async function registerForClass(input: { gymClass: GymClass; athlete: AthletePerson }): Promise<void> {
  await sql(
    `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
     values ($1, $2, $3, $4, 'athlete', $5, 'registered')`,
    [ORG, `walk-reg-${ending()}${ending()}`, input.gymClass.classId, input.athlete.athleteId, input.athlete.accountId],
  );
}

/** The address an emailed sign-in link opens. The email itself never leaves: the offline copy has no mail. */
export async function emailedSignInLink(person: Person): Promise<string> {
  const token = createOpaqueToken();
  await sql(
    `insert into pilot.magic_link_tokens (token_hash, account_id, organization_id, sent_to_email, expires_at) values ($1, $2, $3, $4, now() + interval '15 minutes')`,
    [hashToken(token), person.accountId, ORG, person.email],
  );
  return `/auth/link?token=${token}`;
}
