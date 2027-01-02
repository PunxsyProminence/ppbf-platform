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

async function account(role: Role, label: string, over: { athleteId?: string; pin?: boolean; password?: boolean; provider?: 'ppbf_local' | 'microsoft' } = {}): Promise<Person> {
  const accountId = `walk-${role.replace('_', '-')}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const email = `${accountId}@offline.invalid`;
  pinHash ??= hashPin(PIN);
  passwordHash ??= hashPassword(PASSWORD);
  await sql(
    `insert into pilot.accounts (account_id, login_email, auth_provider, role, organization_id, is_platform_owner, athlete_id, pin_hash, password_hash, password_set_at, active_flag)
     values ($1, $2, $9, $3, $4, $5, $6, $7, $8, case when $8::text is null then null else now() end, true)`,
    [accountId, email, role, ORG, role === 'platform_owner', over.athleteId ?? null, over.pin === false ? null : await pinHash, over.password ? await passwordHash : null, over.provider ?? 'ppbf_local'],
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

/** A parent linked to these children, on the kind of account the office's invite makes ('microsoft', which is also
    what an emailed link and a password sign in to; the app ends a parent's session on any other kind). With a
    password, unless `password` is false: then only an emailed link gets them in. */
export async function makeParent(input: { children: readonly AthletePerson[]; first?: string; password?: boolean }): Promise<ParentPerson> {
  const name = `${input.first ?? 'Parent Pat'} ${ending()}`;
  const person = await account('parent', name, { pin: false, password: input.password ?? true, provider: 'microsoft' });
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

/** A class today that is running now, so registering, "I'm here" and the coach's class page are all open. It ends
    before the gym's midnight. Registering and "I'm here" are left to the screens. */
export async function makeClassToday(input: { coach: Person; title?: string }): Promise<GymClass> {
  const minute = 60_000;
  const isToday = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(at)) === gymDay();
  const now = Date.now();
  let startedAgo = 10;
  while (startedAgo > 0 && !isToday(now - startedAgo * minute)) startedAgo -= 1;
  let endsIn = 45;
  while (endsIn > 0 && !isToday(now + endsIn * minute)) endsIn -= 1;
  if (endsIn < 5) throw new Error('Too close to midnight in the gym (US Eastern) to make a class today. Run the walk at another hour.');
  const title = `${input.title ?? 'Walk class'} ${ending()}`;
  const classId = `walk-class-${ending()}${ending()}`;
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, title, new Date(now - startedAgo * minute), new Date(now + endsIn * minute), input.coach.accountId],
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

/** What a Microsoft sign-in leaves for an admin: the account's provider and one session. The office's account screens
    (invite, codes, PIN reset, coach cover) refuse every other kind of session (requireMicrosoftAuthenticatedPrincipal,
    http.ts), and Microsoft cannot be reached here. Returns the session's cookie value. */
export async function microsoftSession(admin: Person): Promise<string> {
  await sql(`update pilot.accounts set auth_provider = 'microsoft', pin_hash = null where account_id = $1`, [admin.accountId]);
  const token = createOpaqueToken();
  await sql(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method) values ($1, $2, $3, now() + interval '1 hour', 'microsoft')`,
    [hashToken(token), admin.accountId, ORG],
  );
  return token;
}
