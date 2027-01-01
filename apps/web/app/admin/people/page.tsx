'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort, formatGymDateTime } from '@/src/lib/gymTime';
import { isMinor } from '@/src/lib/minorAge';
// A plain constant with no server dependencies, so a client component can
// import it and the admin copy can never drift from what the server sets.
// Same reasoning: credentialPolicy is the single source of truth for which
// door each role signs in through, is dependency-free, and exists precisely
// because sign-in copy drifted from the server's rule. This page carried that
// drift: it told admins every invited adult needs the Microsoft tenant, while
// the server signs coaches, staff, volunteers and parents in by emailed link.
import { OFFLINE_LOCAL_PIN_ROLES, requiredCredentialFor } from '@/src/server/pilot/credentialPolicy';
import type { PilotRole } from '@/src/server/pilot/contracts';
import BackHome from '@/components/BackHome';
import { numberSameNames } from '@/src/shared/coachDisplayName';
import { isGuardianRoleWordOnly } from '@/src/shared/guardianRoleWords';
import { STAFF_LIST_NAME_FLOOR, staffListNameFor } from '@/src/shared/staffListNames';
import {
  STAFF_DISPLAY_NAME_MAX,
  canCarryStaffDisplayName,
  normalizeStaffDisplayName,
} from '@/src/shared/staffDisplayName';
import GymOfficeSafetyStrip from '@/components/GymOfficeSafetyStrip';
import OnTheFloorStaffLine from '@/components/OnTheFloorStaffLine';
import { BUILDING } from '@/components/buildingMap';
import { JOB_BARS } from '@/components/jobBars';
import { useRoomLook } from '@/components/look/roomLook';
import FrontDeskRoom from './FrontDeskRoom';
import s from './FrontDesk.module.css';

import WaitingInvitations from './WaitingInvitations';

/**
 * AS10-2b (lane AS-10; app scrub OFF-05; plan #2018 Q4 A, Q19 A). The office pages that the
 * Capabilities header used to launch, grouped by the admin's job sections (AS-4,
 * components/jobBars.ts) in the bar's order, then the four that sit in no admin section in
 * one row with no heading, in Capabilities' old order. Each link says its door's label in
 * BUILDING, which is the title of the page it opens. Only an organization admin reaches the
 * console that draws this, and each of these pages admits one.
 *
 * Gym Setup is not repeated: the header links it already (AS10-1). Two of the four were linked
 * on Capabilities on purpose: Video Analysis so an organization admin, whom the video upload
 * API admits, can find where to upload a video; Waivers & Consent when it was built, because
 * its backend had sat months with no caller. Keep them linked.
 */
const MOVED_FROM_CAPABILITIES: ReadonlySet<string> = new Set([
  '/admin/athletes', '/admin/export', '/admin/import', '/admin/gear', '/admin/customize', '/operations',
  '/admin/compliance-center',
]);

const OFFICE_PAGES = (JOB_BARS.admin?.sections ?? [])
  .map((section) => ({
    label: section.label,
    links: section.items.flatMap((item) => {
      if (!MOVED_FROM_CAPABILITIES.has(item.href)) return [];
      const door = BUILDING.find((candidate) => candidate.href === item.href);
      // A page with no door has no title to show, so it is left out rather than shown as a bare address.
      return door ? [{ href: door.href, label: door.label }] : [];
    }),
  }))
  .filter((section) => section.links.length > 0);

/** In no admin job section (Q19 A): after the groups, in the order Capabilities had them. */
const UNSECTIONED_FROM_CAPABILITIES = ['/coach/video-analysis', '/coach/drills', '/admin/consent', '/admin/system'];

const OFFICE_PAGES_UNSECTIONED = UNSECTIONED_FROM_CAPABILITIES.flatMap((href) => {
  const door = BUILDING.find((candidate) => candidate.href === href);
  return door ? [{ href: door.href, label: door.label }] : [];
});

interface Member {
  account_id: string;
  login_email: string | null;
  auth_provider: 'ppbf_local' | 'microsoft';
  role: string;
  athlete_id: string | null;
  active_flag: boolean;
  has_pin: boolean;
  membership_active: boolean;
  /** The name the gym typed (Q1 part B), or null. Absent from an older server. */
  staff_display_name?: string | null;
  /** On a guardian's row: the name the gym recorded for them, or null. Absent from an older server. */
  guardian_recorded_name?: string | null;
  /** When the account was added; tells apart two coaches whose names read the same. */
  created_at?: string | null;
}

/** The Add Athlete coach picker's first, empty option. */
const COACH_PLACEHOLDER = 'Choose a coach...';

/**
 * Whether this row gets Deactivate / Reactivate: the rows the deactivate route
 * acts on. Its DEACTIVATABLE_ROLES are coach, staff, volunteer (OD-2026-10-07-009)
 * and athlete (OD-2026-11-19-025); it refuses an athlete with no PIN yet,
 * whose login already reads "Awaiting activation", so that row gets no switch.
 * Offering one that always fails is a broken button.
 */
function canSwitchSignIn(member: Member): boolean {
  if (member.role === 'coach' || member.role === 'staff' || member.role === 'volunteer') return true;
  return member.role === 'athlete' && member.has_pin;
}

/** Either flag off: the row reads Deactivated and its switch offers Reactivate. */
function isSwitchedOffRow(member: Member): boolean {
  return !member.active_flag || !member.membership_active;
}

/** An athlete switched off on this page (OD-2026-11-19-025): Reactivate is the row's way back. */
function isSwitchedOffAthlete(member: Member): boolean {
  return member.role === 'athlete' && canSwitchSignIn(member) && isSwitchedOffRow(member);
}

/**
 * A login made on the old PIN path for someone who is not an athlete (the
 * stranded-guardian finding, #115). Nothing signs it in: the Microsoft sign-in
 * matches provider 'microsoft' only, and a session on a non-athlete
 * ppbf_local account is revoked the moment it is read (auth.ts).
 */
function isOldPinLogin(member: Member): boolean {
  return member.auth_provider === 'ppbf_local' && member.role !== 'athlete';
}

/**
 * Repair Sign-In: the rows POST /api/pilot/admin/accounts/repair-auth-provider
 * repairs, as far as the roster shows them (its SQL also needs the login
 * switched on and a sign-in address, and refuses the platform owner,
 * auth.ts repairStrandedGuardianAuthProvider). A repaired platform owner login
 * would still be refused by the Microsoft sign-in unless it is the primary
 * owner's, so the row never offers it.
 */
function canRepairSignIn(member: Member): boolean {
  return isOldPinLogin(member)
    && member.role !== 'platform_owner'
    && !isSwitchedOffRow(member)
    && Boolean(member.login_email?.trim());
}

/**
 * Reset Microsoft Sign-In (CL-A19, OD-2026-10-06-016): only a Microsoft-provider
 * login can hold a Microsoft link, and the route acts on an active member of
 * this gym, never the platform owner and never the caller (whose own row is
 * left out where the page draws it).
 */
function canResetMicrosoft(member: Member): boolean {
  return member.auth_provider === 'microsoft' && member.role !== 'platform_owner' && !isSwitchedOffRow(member);
}

/**
 * Clear Labelling PIN (lane OFF, OFF-3; OD-2026-10-03-001 H3: an organization
 * admin can clear it but never see or choose it). The rows whose role here can
 * hold one (LABELLER_ACCOUNT_ROLES, labellerCredentials.ts), switched on. The
 * roster cannot say who has a PIN; the DELETE's `cleared` answer does.
 */
const LABELLING_PIN_ROLES: readonly string[] = ['coach', 'organization_admin', 'admin'];

function canClearLabellingPin(member: Member): boolean {
  return LABELLING_PIN_ROLES.includes(member.role) && !isSwitchedOffRow(member);
}

/** How a repaired login signs in, from the credential policy, as the Sign-in column says it. */
function repairedSignInWords(role: string, email: string): string {
  let credential: ReturnType<typeof requiredCredentialFor> | null = null;
  try {
    credential = requiredCredentialFor({ role: role as PilotRole });
  } catch {
    credential = null;
  }
  if (credential === 'magic_link') return `with an emailed link sent to ${email}`;
  if (credential === 'microsoft') return `with Microsoft, as ${email}`;
  return `as ${email}`;
}

/**
 * The armed controls a row still shows after a re-read. An armed control is
 * kept only while its row still offers it: one armed before the row changed
 * (switched off, reset to a new code, redeemed elsewhere) must not come back
 * armed, one tap from acting, when the row offers it again.
 */
function rowStillOffers(
  member: Member | undefined,
  control: 'code' | 'signOut' | 'deactivate' | 'reset' | 'repair' | 'clearPin',
): boolean {
  if (!member) return false;
  if (control === 'code') {
    return member.auth_provider === 'ppbf_local' && member.role === 'athlete' && !isSwitchedOffAthlete(member);
  }
  if (control === 'signOut') return !isSwitchedOffAthlete(member);
  if (control === 'reset') return canResetMicrosoft(member);
  if (control === 'repair') return canRepairSignIn(member);
  if (control === 'clearPin') return canClearLabellingPin(member);
  return canSwitchSignIn(member) && !isSwitchedOffRow(member);
}

/** A row of pilot.athletes, with the login account joined on if it has one. */
interface RosterAthlete {
  athlete_id: string;
  full_name: string;
  account_id: string | null;
  account_active: boolean | null;
  has_pin: boolean;
  account_updated_at: string | null;
}

/**
 * One guardian-to-athlete link. This is what a parent account actually reads
 * through — a parent with no link signs in and resolves no children — so it is
 * shown on the row rather than left for the family to discover.
 */
interface GuardianLink {
  account_id: string;
  parent_id: string;
  athlete_id: string;
  athlete_full_name: string;
  relationship_to_athlete: string;
  /** The athlete is 18 or older: the link no longer answers for the guardian. */
  link_ended?: boolean;
}

type Tab = 'people' | 'invite-staff' | 'add-athlete';

/**
 * The tab a link to this page names (`?tab=invite-staff`, `?tab=add-athlete`),
 * so Gym Setup's steps open their own form rather than the roster (lane AS-10,
 * OFF-09). Anything else, or no value, opens Everyone, as before.
 */
function tabFromAddress(): Tab {
  if (typeof window === 'undefined') return 'people';
  const value = new URLSearchParams(window.location.search).get('tab');
  return value === 'invite-staff' || value === 'add-athlete' ? value : 'people';
}

/**
 * The invite role a link names (`?tab=invite-staff&role=parent`), so Gym
 * Setup's guardian step opens the invite with Parent / Guardian chosen, not
 * Coach (lane AS-10, AS10-1 review). Only a role the invite form itself
 * offers, and only on the invite tab; anything else keeps Coach, as before.
 */
function inviteRoleFromAddress(): string {
  if (typeof window === 'undefined') return 'coach';
  const search = new URLSearchParams(window.location.search);
  const value = search.get('role');
  return search.get('tab') === 'invite-staff' && STAFF_ROLES.some((option) => option.value === value) ? (value as string) : 'coach';
}

/** The date of birth on file for the athlete a code was just issued to, as POST /api/pilot/athletes/get reads it. */
type DobOnFile = { state: 'reading' } | { state: 'read'; dob: string | null } | { state: 'unread' };

/** How long the date-of-birth read may take before the step is offered anyway (the minor's default). */
const DOB_READ_TIMEOUT_MS = 8000;

/**
 * What comes after a sign-in code (lane AS-10, OFF-07; Overwatch Q7 A): the
 * guardian, the waivers and the media consent, one tap each, under the code.
 *
 * "Next: add a guardian" is left off only when the date of birth ON FILE makes
 * the athlete 18 or over: a guardian link to an adult starts dormant
 * (OD-2026-10-07-008) and the server refuses it (lane GA). An unknown date of
 * birth is a minor's (OD-2026-10-04-010), and so is one this page could not
 * read, or not read within DOB_READ_TIMEOUT_MS. The rule is isMinor, the same
 * one guardianLinkEnded asks. Nothing is shown about the athlete's age; the
 * step is there or it is not.
 */
function CodeNextSteps({ athleteId, onAddGuardian }: { readonly athleteId: string; readonly onAddGuardian: () => void }) {
  const [onFile, setOnFile] = useState<DobOnFile>({ state: 'reading' });

  useEffect(() => {
    const controller = new AbortController();
    let unmounted = false;
    // The first answer settles it: the read's, or the clock's. A read that has
    // not answered in time is a read that did not answer: the minor's default,
    // and a late answer is not taken.
    let settled = false;
    const settle = (next: DobOnFile) => {
      if (unmounted || settled) return;
      settled = true;
      setOnFile(next);
    };
    const timer = setTimeout(() => {
      settle({ state: 'unread' });
      controller.abort();
    }, DOB_READ_TIMEOUT_MS);
    void (async () => {
      try {
        // This one athlete's row only (the route admits the gym admin).
        const response = await fetch(`${apiBase()}/api/pilot/athletes/get`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ athlete_id: athleteId }),
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => null)) as { found?: unknown; athlete?: { athlete_id?: unknown; dob?: unknown } } | null;
        if (!response.ok || !payload || typeof payload.found !== 'boolean') throw new Error('unread');
        const row = payload.found && payload.athlete?.athlete_id === athleteId ? payload.athlete : null;
        // Not found: nothing on file to go by, so the minor's default.
        settle({ state: 'read', dob: row && typeof row.dob === 'string' ? row.dob : null });
      } catch {
        settle({ state: 'unread' });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      unmounted = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [athleteId]);

  // Offered once the read has answered, so the step never shows and then goes.
  const offerGuardian = onFile.state === 'unread' || (onFile.state === 'read' && isMinor(onFile.dob, new Date()));

  return (
    <nav aria-label="Next steps" className="mt-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]">
      {/* While the record is read, say so: the steps below are not yet all of them. */}
      {onFile.state === 'reading' && <p className="t-muted">Checking the athlete&apos;s record…</p>}
      {offerGuardian && (
        <button type="button" onClick={onAddGuardian} className="btn">
          Next: add a guardian
        </button>
      )}
      <Link href="/admin/consent" className="btn btn--ghost">
        Waivers &amp; Consent
      </Link>
      <Link href="/admin/athlete-consent" className="btn btn--ghost">
        Media Consent Audit
      </Link>
    </nav>
  );
}

/**
 * The two genuinely different jobs behind "add an athlete". They were
 * previously collapsed into one form that only did `existing`, which is why an
 * admin adding their first athlete hit "Athlete not found in organization" —
 * there was no surface anywhere that created the roster record itself.
 */
type AthleteMode = 'new' | 'existing';

const STAFF_ROLES = [
  { value: 'coach', label: 'Coach', blurb: 'Works with assigned athletes; sees their sessions and notes.' },
  { value: 'staff', label: 'Staff', blurb: 'General gym staff without coaching assignments.' },
  { value: 'volunteer', label: 'Volunteer', blurb: 'Limited helper access.' },
  {
    value: 'parent',
    label: 'Parent / Guardian',
    blurb: 'Sees only the athletes you link them to below, and nothing else in the gym.',
  },
];

/**
 * pilot.guardian_links.relationship_to_athlete is plain `text`, so the
 * vocabulary is convention. A fixed list keeps the intake path and this form
 * writing the same words for the same relationship, and "Other" carries the
 * cases a list cannot anticipate without inviting free text everywhere.
 */
const GUARDIAN_RELATIONSHIPS = [
  { value: 'mother', label: 'Mother' },
  { value: 'father', label: 'Father' },
  { value: 'guardian', label: 'Legal guardian' },
  { value: 'grandparent', label: 'Grandparent' },
  { value: 'other', label: 'Other family member' },
];

const ATHLETE_MODES: Array<{ value: AthleteMode; label: string; blurb: string }> = [
  {
    value: 'new',
    label: 'New to the gym',
    blurb: 'Nobody has entered them anywhere yet. Creates their roster record and their sign-in together.',
  },
  {
    value: 'existing',
    label: 'Already on the roster',
    blurb: 'Their record already exists — promoted from an intake application, say — and they only need a way to sign in.',
  },
];

/**
 * pilot.athletes.gym_status is plain `text` with no database constraint, so
 * the vocabulary is only held together by convention. These are the values the
 * seed importer documents and the gate scripts write, and the coach workspace
 * displays gym_status verbatim as an athlete's track — a free-text box here
 * would fragment all three.
 */
const GYM_STATUS_OPTIONS = [
  { value: 'active', label: 'Active — training and competing' },
  { value: 'training', label: 'Training — in the gym, not competing yet' },
  { value: 'inactive', label: 'Inactive — on the roster but not attending' },
];

function roleLabel(role: string): string {
  if (role === 'organization_admin' || role === 'admin') return 'Gym Admin';
  if (role === 'platform_owner') return 'Platform Owner';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

/**
 * The name a roster row has, or null. A guardian: the name the gym recorded
 * (first, as in the session bar), else the name the login gives unless that is
 * only a role word (guardian@); never an athlete's roster name, even when the
 * row carries an athlete_id. Anyone else: the athlete's roster name, else for
 * an adult what staffListNameFor reads (the typed staff name, else the name the
 * login gives). An athlete is never named from a login. Never the sign-in
 * address or the account id (OD-2026-10-06-025).
 */
function recordedNameFor(member: Member, athlete: RosterAthlete | undefined): string | null {
  const guardian = member.role === 'parent';
  const recorded = (guardian ? member.guardian_recorded_name : athlete?.full_name)?.trim();
  if (recorded) return recorded;
  if (member.role === 'athlete') return null;
  const name = staffListNameFor(member);
  return name === STAFF_LIST_NAME_FLOOR || (guardian && isGuardianRoleWordOnly(name)) ? null : name;
}

/**
 * Describes whether a person can actually sign in AND see the thing their role
 * exists for, which is the question an admin is really asking when they look
 * at this list. A row can exist and still be unusable in several very
 * different ways, and they have different fixes.
 *
 * A guardian is the case worth spelling out: a parent account signs in
 * perfectly well with no guardian link and then resolves no children, so
 * "Signs in with Microsoft" alone would describe a working account that shows
 * a family an empty page.
 *
 * `guardianLinkCount` is null when the guardian links could not be read at
 * all, which is reported as unknown rather than as zero.
 */
function signInStatus(
  member: Member,
  guardianLinkCount: number | null,
  viewerOnMicrosoft: boolean,
): { label: string; tone: 'ok' | 'pending' | 'blocked' } {
  if (member.role === 'athlete' && member.auth_provider === 'ppbf_local' && !member.has_pin) {
    return { label: 'Awaiting activation', tone: 'pending' };
  }
  if (!member.active_flag || !member.membership_active) {
    return { label: 'Deactivated', tone: 'blocked' };
  }

  // Before the role's door below: that door is not open to this login. Not
  // said of an organization admin or coach seen from a PIN session: an admin
  // is on one only in the offline local runtime, where those two roles do
  // sign in by PIN (credentialPolicy OFFLINE_LOCAL_PIN_ROLES).
  if (
    isOldPinLogin(member)
    && (viewerOnMicrosoft || !(OFFLINE_LOCAL_PIN_ROLES as readonly string[]).includes(member.role))
  ) {
    return { label: 'Cannot sign in: old PIN login', tone: 'blocked' };
  }

  if (member.role === 'parent') {
    if (guardianLinkCount === null) {
      return { label: 'Guardian links could not be read', tone: 'pending' };
    }
    if (guardianLinkCount === 0) {
      return { label: 'Linked to no athlete — would see nothing', tone: 'blocked' };
    }
  }

  // The door is decided by ROLE (credentialPolicy), not by the stored
  // auth_provider: the magic-link issue and consume paths both key on the
  // role, so a parent row that happens to carry provider 'microsoft' still
  // signs in with the emailed link. Labelling by provider here was this
  // page's own copy drift.
  let credential: ReturnType<typeof requiredCredentialFor> | null = null;
  try {
    credential = requiredCredentialFor({ role: member.role as PilotRole });
  } catch {
    // A legacy row with a role outside the vocabulary: fall through to the
    // provider-based labels below rather than crashing the roster.
  }

  if (credential === 'magic_link') {
    if (!member.login_email) {
      return { label: 'No email on file — cannot receive a sign-in link', tone: 'blocked' };
    }
    return { label: 'Signs in with an email link', tone: 'ok' };
  }

  if (credential === 'microsoft' || member.auth_provider === 'microsoft') {
    return { label: 'Signs in with Microsoft', tone: 'ok' };
  }

  if (!member.has_pin) {
    return { label: 'Has not set a PIN yet', tone: 'pending' };
  }

  return { label: 'PIN set', tone: 'ok' };
}

/**
 * Shown when someone reaches this page whose role cannot use it -- in
 * practice a platform owner arriving by bookmark or typed URL, since the
 * header entry point is hidden for them.
 *
 * Every route behind this console is organization-scoped and rejects a
 * platform owner by design: managing a gym's roster belongs to that gym's
 * admin. Rather than let the roster fetch fail with a bare "Forbidden", say
 * why and point at the surface that does the caller's job.
 */
function WrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Console</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>People is managed per gym</h1>
        <p className="t-body">
          This console belongs to a gym admin — it manages one organization&apos;s coaches, staff, and athletes. As
          platform owner you create organizations and appoint their admins, and they take it from there.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-[var(--s3)]">
          <Link href="/admin/organizations" className="btn">
            Get Your Gym Online
          </Link>
          <BackHome />
        </div>
      </div>
    </main>
  );
}

function PeopleConsoleContent({
  microsoftSession,
  ownAccountId,
}: {
  readonly microsoftSession: boolean;
  /** The signed-in admin's account: Reset Microsoft Sign-In is never offered on it (the route refuses it). */
  readonly ownAccountId: string | null;
}) {
  // Read once from the address. Nothing behind RoleSessionGate renders on the
  // server, so this first render is already the browser's.
  const [tab, setTab] = useState<Tab>(tabFromAddress);
  const desk = useRoomLook('frontDesk') === 'new';
  const [members, setMembers] = useState<Member[]>([]);
  // False until the staff read answers: an unread list is not an empty gym.
  const [membersAvailable, setMembersAvailable] = useState(false);
  const [guardianLinks, setGuardianLinks] = useState<GuardianLink[]>([]);
  // Distinct from an empty list: the roster read can succeed while the
  // guardian links are absent, and "no links returned" must never be shown as
  // "this guardian is linked to nobody".
  const [guardianLinksAvailable, setGuardianLinksAvailable] = useState(false);
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [rosterAvailable, setRosterAvailable] = useState(false);
  // The gym's registered name. The organization id is never printed (F-008).
  const [organizationName, setOrganizationName] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Invite staff form
  const [inviteEmail, setInviteEmail] = useState('');
  /** Goes up when someone was asked to join, so the list of open questions is read again. */
  const [askedCount, setAskedCount] = useState(0);
  const [inviteRole, setInviteRole] = useState(inviteRoleFromAddress);

  // Guardian half of a parent invite. The server refuses the parent role
  // without all three, because the account is only useful attached to a child.
  const [guardianFullName, setGuardianFullName] = useState('');
  const [guardianAthleteId, setGuardianAthleteId] = useState('');
  const [guardianRelationship, setGuardianRelationship] = useState(GUARDIAN_RELATIONSHIPS[0].value);

  // Which guardian link the admin has asked to remove, held so the removal
  // needs a second, explicit confirmation on the row itself.
  const [pendingUnlink, setPendingUnlink] = useState<{ accountId: string; athleteId: string } | null>(null);
  // The guardian record being moved to a new email, and the email typed.
  const [pendingMove, setPendingMove] = useState<{ accountId: string; parentId: string } | null>(null);
  const [moveEmail, setMoveEmail] = useState('');
  /* THE LIGHT ONE.
     POST /api/pilot/admin/accounts/revoke has existed since sessions did and
     nothing on any screen called it. Its sibling in the same directory,
     accounts/pin-reset, has had a control on this page all along -- so an
     admin who needed to end a live session could only reach the heavy action,
     which nulls the pin_hash, clears active_flag AND revokes, leaving the
     person locked out until somebody redeems a new activation code.

     A coach who left the gym tablet signed in, or a guardian whose phone was
     taken, needs the session ended and nothing else. Armed per row because it
     interrupts somebody mid-use, and that should not be a stray tap on a
     roster. */
  const [revokeArmedId, setRevokeArmedId] = useState<string | null>(null);
  /* THE HEAVY ONE FOR STAFF (Jason 2026-10-07, OD-2026-10-07-009, "Yes, org
     admin can"): switch a departed coach, staff member or volunteer off, and
     an athlete who has activated, the same way (OD-2026-11-19-025). The
     route ends their sessions and stops their sign-in; reactivation restores
     it. Armed per row like the sign-out above, because a stray tap here locks
     a colleague out. The server decides who may be switched off; this page
     only offers the control where the server would say yes. */
  const [deactivateArmedId, setDeactivateArmedId] = useState<string | null>(null);
  /* A NEW ACTIVATION CODE IS THE HEAVY ONE FOR AN ATHLETE (lane L31, gap check
     (b) step 4): pin-reset nulls their PIN, switches the account off and signs
     them out everywhere until the new code is redeemed. It sat one tap away,
     beside the armed Sign Out and Deactivate, so it is armed per row the same
     way and names what it does before it does it. */
  const [codeArmedId, setCodeArmedId] = useState<string | null>(null);
  /* SIGN-IN RECOVERY (lane OFF, OFF-1). Reset Microsoft Sign-In unlinks a
     login's Microsoft account and signs the person out everywhere (CL-A19,
     OD-2026-10-06-016); Repair Sign-In moves an old-PIN login onto the door
     its role signs in by (#115). Each armed per row, like Deactivate. */
  const [resetArmedId, setResetArmedId] = useState<string | null>(null);
  const [repairArmedId, setRepairArmedId] = useState<string | null>(null);
  /* Clear Labelling PIN (lane OFF, OFF-3), armed per row the same way. */
  const [clearPinArmedId, setClearPinArmedId] = useState<string | null>(null);
  /* THE NAME THE GYM TYPES for a coach or staff member (parent-portal Q1
     part B; the screens that name coaches read it from the next pull request
     on, so this page claims nothing about what families see). One row edits at a time;
     the draft is what the admin is typing, checked by the same rule the server
     applies before it is sent. */
  const [nameEditId, setNameEditId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  // Said next to the box, not in the banner at the top of a long list.
  const [nameError, setNameError] = useState('');
  // The roster's box and role filter (lane AS-10, AS10-2a; see "FIND A PERSON ON THE ROSTER" below).
  const [rosterFind, setRosterFind] = useState('');
  const [rosterRole, setRosterRole] = useState('all');
  /* RE-INVITING IS HOW A ROLE CHANGES (staffProvisioning.ts), and the form
     said nothing when the address already belonged to someone in the gym: a
     coach re-invited as a guardian silently became a guardian. Now a role
     change is named before it is made, and only a separate confirm button
     makes it. The server holds the same line (ROLE_CHANGE_UNCONFIRMED), so an
     account this page did not list, or a role changed since it loaded, is
     named too. Editing the address or the role takes it back. */
  const [pendingRoleChange, setPendingRoleChange] = useState<{ email: string; role: string; fromRole: string } | null>(null);

  // Add athlete form. account_id and athlete_id are shared by both modes; the
  // rest of the roster fields are only sent when creating a new record.
  const [athleteMode, setAthleteMode] = useState<AthleteMode>('new');
  const [athleteAccountId, setAthleteAccountId] = useState('');
  const [athleteId, setAthleteId] = useState('');
  // Whether the admin has edited the record id themselves. Until they have,
  // the field shows the next free ath-NNN; afterwards it is theirs, including
  // when they have deliberately emptied it.
  const [athleteIdTouched, setAthleteIdTouched] = useState(false);
  const [athleteFullName, setAthleteFullName] = useState('');
  const [athleteDob, setAthleteDob] = useState('');
  const [athleteWeightClass, setAthleteWeightClass] = useState('');
  const [athleteGymStatus, setAthleteGymStatus] = useState(GYM_STATUS_OPTIONS[0].value);
  const [athleteEmergencyContact, setAthleteEmergencyContact] = useState('');
  // Starts empty so nothing is submitted until a real coach is chosen:
  // pilot.athletes.coach_id is `not null` and carries a foreign key to
  // pilot.accounts, so any placeholder token is rejected by the database as
  // a foreign key violation, which surfaces only as an opaque 500.
  const [athleteCoachId, setAthleteCoachId] = useState('');

  // Which athlete_id already has its roster record written server-side by this
  // form. Creating an athlete is two writes against two routes, and the second
  // one can fail on its own (a taken sign-in ID, say). Remembering the first
  // write means the retry links the record it already made instead of
  // re-posting it and tripping the duplicate check.
  const [rosterCreatedFor, setRosterCreatedFor] = useState('');

  // The plaintext activation code exists only in this response and is shown
  // once; only its hash is persisted server-side.
  // The slip is at the top of the page and the button that makes it can be far
  // down the list, so a new one is brought into sight and gets the focus.
  const slipHeading = useRef<HTMLHeadingElement>(null);
  const [createdAthlete, setCreatedAthlete] = useState<{
    accountId: string;
    activationCode: string;
    expiresAt: string;
    /** The roster record the code's login is for, so the next steps can name it; null when this page cannot tell. */
    athleteId: string | null;
  } | null>(null);
  useEffect(() => {
    if (createdAthlete) slipHeading.current?.focus();
  }, [createdAthlete]);

  // Resolves to the guardian links this read returned, or null when it gave
  // none, for a caller that must check the fresh links (the guardian remove).
  // keepOnFailure: the re-read after a lost reply (ADMINRECS-1, 32B-F4). A
  // failed re-read then leaves the list already on screen as it was, but a
  // roster it could not read still counts as unread: that list may hold an
  // athlete the kept roster does not name.
  const load = useCallback(async (keepOnFailure = false): Promise<GuardianLink[] | null> => {
    if (!keepOnFailure) setError('');
    // Whether THIS call replaced the roster. A reload that fails part way must
    // not leave the previous roster standing as though it were current: the
    // record-ID suggestion is worked out from it, and a stale one names the id
    // an admin has just used as the gym's next free one.
    let rosterRefreshed = false;
    // An unread roster takes the athlete rows' account controls away. Whatever
    // was armed is dropped, so none comes back armed when the roster returns.
    const rosterUnread = () => {
      setRosterAvailable(false);
      setCodeArmedId(null);
      setRevokeArmedId(null);
      setDeactivateArmedId(null);
      setResetArmedId(null);
    };
    try {
      const [membersResponse, rosterResponse] = await Promise.all([
        fetch(`${apiBase()}/api/pilot/admin/staff`, { method: 'GET', credentials: 'include' }),
        fetch(`${apiBase()}/api/pilot/admin/athlete-pin-directory`, { method: 'GET', credentials: 'include' }),
      ]);

      // The roster directory is what lets an admin pick an existing athlete
      // instead of typing an id from memory, and it is also how this page
      // catches an athlete_id collision before the create is sent. If it is
      // unavailable the tab degrades to a text box rather than losing the
      // ability to add anyone.
      //
      // Read before the staff check below, and on its own: that check throws,
      // and a throw used to skip this block entirely, keeping an old roster
      // marked available after the reload that should have replaced it.
      const rosterPayload = (await rosterResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        items?: RosterAthlete[];
      };
      if (rosterResponse.ok && rosterPayload.ok) {
        setRoster(rosterPayload.items || []);
        setRosterAvailable(true);
        rosterRefreshed = true;
      } else {
        rosterUnread();
      }

      const membersPayload = (await membersResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        members?: Member[];
        guardian_links?: GuardianLink[];
        organization_id?: string;
        organization_name?: string | null;
        error?: string;
      };

      if (!membersResponse.ok || !membersPayload.ok) {
        throw new Error(membersPayload.error || 'Unable to load your gym roster');
      }

      const nextMembers = membersPayload.members || [];
      setMembers(nextMembers);
      const byId = (id: string | null) => (id ? nextMembers.find((m) => m.account_id === id) : undefined);
      setCodeArmedId((id) => (rowStillOffers(byId(id), 'code') ? id : null));
      setRevokeArmedId((id) => (rowStillOffers(byId(id), 'signOut') ? id : null));
      setDeactivateArmedId((id) => (rowStillOffers(byId(id), 'deactivate') ? id : null));
      setResetArmedId((id) => (rowStillOffers(byId(id), 'reset') ? id : null));
      setRepairArmedId((id) => (rowStillOffers(byId(id), 'repair') ? id : null));
      setClearPinArmedId((id) => (rowStillOffers(byId(id), 'clearPin') ? id : null));
      // A role filter nobody holds any more is dropped for good: left in place,
      // it would switch itself back on when someone with that role is added later.
      setRosterRole((role) => (role === 'all' || nextMembers.some((m) => roleLabel(m.role) === role) ? role : 'all'));
      // The other things that hold a row in view (rowHeld) end with what they
      // were about: a name editor on a row that can no longer carry a name, a
      // guardian remove or move whose link is no longer there. Otherwise a row
      // would stay held with nothing open on it.
      const nextLinks = Array.isArray(membersPayload.guardian_links) ? membersPayload.guardian_links : [];
      setNameEditId((id) => (id && nextMembers.some((m) => m.account_id === id && canCarryStaffDisplayName(m.role)) ? id : null));
      setPendingUnlink((pending) =>
        pending && nextLinks.some((link) => link.account_id === pending.accountId && link.athlete_id === pending.athleteId) ? pending : null);
      setPendingMove((pending) =>
        pending && nextLinks.some((link) => link.account_id === pending.accountId && link.parent_id === pending.parentId) ? pending : null);
      setMembersAvailable(true);
      setOrganizationName(membersPayload.organization_name?.trim() || '');

      // Only an actual array counts as an answer. Anything else leaves every
      // parent row reporting that the links are unknown, which is the truth.
      if (Array.isArray(membersPayload.guardian_links)) {
        setGuardianLinks(membersPayload.guardian_links);
        setGuardianLinksAvailable(true);
        return membersPayload.guardian_links;
      }
      if (!keepOnFailure) {
        setGuardianLinks([]);
        setGuardianLinksAvailable(false);
      }
      return null;
    } catch (loadError) {
      // A rejected request (the network, not a refusal), of either read, lands
      // here before the roster was taken. Same treatment as a refused roster
      // read: unavailable, which is what it is for this load.
      if (!rosterRefreshed) {
        rosterUnread();
      }
      if (keepOnFailure) return null;
      setMembersAvailable(false);
      setError(loadError instanceof Error ? loadError.message : 'Unable to load your gym roster');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const pendingAthletes = useMemo(
    // Athletes only: the banner says "athletes cannot sign in yet", and an
    // athlete with no PIN is inactive by design until the code is redeemed
    // (activation.ts), which is why signInStatus reads it "Awaiting activation".
    () => members.filter((member) => member.role === 'athlete' && member.auth_provider === 'ppbf_local' && !member.has_pin),
    [members],
  );

  const coachOptions = useMemo(
    () => members.filter((member) => member.role === 'coach' && member.active_flag && member.membership_active),
    [members],
  );

  /* The coach picker names each coach as the gym typed it (staff name), or as
     their login reads when none is typed (lane U1, SC2-5; dry-run line 23: it
     showed a bare login email). Never the sign-in address or the account id
     (OD-2026-10-06-025): two who read the same are numbered, and dated by when
     the account was added, as the schedule's coach picker words it. */
  const coachPickerLabels = useMemo(() => {
    // The placeholder takes part in the numbering, so no coach reads the same as it.
    const [, ...labels] = numberSameNames([
      { name: COACH_PLACEHOLDER, added: null },
      ...coachOptions.map((coach) => ({ name: staffListNameFor(coach), added: formatGymDateShort(coach.created_at) })),
    ]);
    return new Map(coachOptions.map((coach, index) => [coach.account_id, labels[index]]));
  }, [coachOptions]);

  // Athletes on the roster with no login yet — exactly the population path (B)
  // exists to serve, and the reason it can be a picker instead of a text box.
  const unlinkedAthletes = useMemo(() => roster.filter((athlete) => !athlete.account_id), [roster]);

  const guardianLinksByAccount = useMemo(() => {
    const byAccount = new Map<string, GuardianLink[]>();
    for (const link of guardianLinks) {
      const existing = byAccount.get(link.account_id);
      if (existing) {
        existing.push(link);
      } else {
        byAccount.set(link.account_id, [link]);
      }
    }
    return byAccount;
  }, [guardianLinks]);

  const strandedGuardians = useMemo(
    () =>
      guardianLinksAvailable
        ? members.filter(
            (member) =>
              member.role === 'parent'
              && member.active_flag
              && member.membership_active
              && !guardianLinksByAccount.has(member.account_id),
          )
        : [],
    [guardianLinksAvailable, guardianLinksByAccount, members],
  );

  /**
   * Why a parent cannot be invited right now, or null when they can.
   *
   * A guardian link points at one athlete record, and picking the wrong child
   * hands an adult another family's records. So the choice is made from the
   * roster the server returned or not at all — never from an id typed blind
   * against a roster this page could not read.
   */
  // Still loading is not "could not be read": Gym Setup's guardian link lands
  // here with Parent chosen before the first read answers (AS10-1 review).
  const parentInviteBlockedReason = loading && !rosterAvailable
    ? 'Your gym roster is still being read.'
    : !rosterAvailable
    ? 'Your gym roster could not be read, so there is no verified list of athletes to link a guardian to. Reload this page and try again.'
    : roster.length === 0
      ? 'There are no athlete records in your gym yet. Add the athlete first, then invite their guardian.'
      : null;

  const rosterNoticeShown = !loading && !rosterAvailable && members.some((member) => member.role === 'athlete');

  const rosterById = useMemo(() => new Map(roster.map((athlete) => [athlete.athlete_id, athlete])), [roster]);
  /* A person in this page's rows, lines and control labels: their name, else
     their role and that no name is held. Never the sign-in address or the
     account id (OD-2026-10-06-025). Rows that read the same are numbered, and
     dated by when the account was added (numberSameNames). */
  const personLabels = useMemo(() => {
    const labels = numberSameNames(members.map((member) => {
      const athlete = member.athlete_id ? rosterById.get(member.athlete_id) : undefined;
      // A roster that could not be read is not a name nobody recorded.
      const missing = member.role === 'athlete' && !rosterAvailable ? 'name could not be read' : 'name not recorded';
      return {
        name: recordedNameFor(member, athlete) ?? `${roleLabel(member.role)}, ${missing}`,
        added: formatGymDateShort(member.created_at),
      };
    }));
    return new Map(members.map((member, index) => [member.account_id, labels[index]]));
  }, [members, rosterById, rosterAvailable]);
  const personLabel = (accountId: string): string => personLabels.get(accountId) ?? 'Name not recorded';

  /*
   * FIND A PERSON ON THE ROSTER (lane AS-10, PR AS10-2a; app scrub OFF-06): a
   * box and a role filter, in Athlete Records' own pattern. They only narrow
   * what is shown; nothing is re-read.
   *
   * The box searches the person's name and the staff name the gym typed, an
   * adult's sign-in address (not shown on the row), and a PIN athlete's sign-in
   * ID, which is what the athlete types at the tablet. A row with no name is
   * not found by the words standing in for one.
   */
  // The roles present, by the Role column's own words ("Gym Admin" covers both
  // admin names), in the roster's order.
  const rosterRoleOptions = Array.from(new Set(members.map((member) => roleLabel(member.role))));
  // rosterRole always names a role present: load(), the only place the roster
  // changes, resets it to All roles in the same step when nobody holds it.
  const rosterMatches = (member: Member, find: string, role: string): boolean => {
    if (role !== 'all' && roleLabel(member.role) !== role) return false;
    const needle = find.trim().toLowerCase();
    if (!needle) return true;
    const shown: Array<string | null | undefined> = [member.staff_display_name];
    const athlete = member.athlete_id ? rosterById.get(member.athlete_id) : undefined;
    if (recordedNameFor(member, athlete)) shown.push(personLabel(member.account_id));
    if (member.role !== 'athlete') shown.push(member.login_email);
    if (member.auth_provider === 'ppbf_local' && member.role === 'athlete') shown.push(member.account_id);
    return shown.some((text) => typeof text === 'string' && text.toLowerCase().includes(needle));
  };
  /*
   * A row with something armed or open on it stays in view whatever the box
   * and the role say, until that is confirmed or cancelled. So nothing armed is
   * ever out of sight, and nothing can come back armed, one tap from acting,
   * when the list changes -- by typing, by choosing a role, or by a re-read
   * that changes a name or a role (the rule rowStillOffers keeps for what a row
   * offers). A name being edited stays put too, so its field is never
   * re-opened under the admin's typing.
   */
  const rowHeld = (accountId: string): boolean =>
    accountId === revokeArmedId
    || accountId === codeArmedId
    || accountId === deactivateArmedId
    || accountId === resetArmedId
    || accountId === repairArmedId
    || accountId === clearPinArmedId
    || accountId === nameEditId
    || accountId === pendingUnlink?.accountId
    || accountId === pendingMove?.accountId;
  const matchingIds = new Set(
    members.filter((member) => rosterMatches(member, rosterFind, rosterRole)).map((member) => member.account_id),
  );
  const shownMembers = members.filter((member) => matchingIds.has(member.account_id) || rowHeld(member.account_id));
  // Rows in view only because something is open on them: said in the caption,
  // so a held row never reads as a match for what was typed.
  const keptOpenCount = shownMembers.length - matchingIds.size;
  const rosterNarrowed = matchingIds.size !== members.length;

  /**
   * The next unused ath-NNN for this gym.
   *
   * Reads the highest existing number and adds one, rather than counting rows:
   * counting hands out ath-004 to a roster of four that has already used
   * ath-007, and the create route would refuse it -- safe, but it leaves the
   * admin typing numbers until one sticks. Ids that do not fit the pattern are
   * ignored rather than parsed, so a gym mixing conventions still gets a usable
   * suggestion instead of NaN.
   *
   * Empty when the roster could not be read (or has not arrived yet). An empty
   * roster state then means "unknown", not "no athletes", and highest+1 over
   * nothing is ath-001 -- which the field used to present as the next free id
   * for the gym. The box stays empty and the copy under the label says why.
   */
  const suggestedAthleteId = useMemo(() => {
    if (!rosterAvailable) {
      return '';
    }
    let highest = 0;
    for (const athlete of roster) {
      const match = /^ath-(\d+)$/i.exec(athlete.athlete_id.trim());
      if (match) {
        highest = Math.max(highest, Number.parseInt(match[1], 10));
      }
    }
    return `ath-${String(highest + 1).padStart(3, '0')}`;
  }, [roster, rosterAvailable]);

  /**
   * The id actually in the field: the suggestion until the admin touches it,
   * theirs from then on.
   *
   * Derived rather than seeded through an effect. Writing state from an effect
   * is CI-blocked here (react-hooks/set-state-in-effect) and would also fight
   * the admin: the roster arrives after first render, so a seeding effect would
   * overwrite an id they had already started typing.
   *
   * `athleteIdTouched` is what makes a DELIBERATELY EMPTY field stay empty. A
   * plain `athleteId || suggestion` fallback snaps back to the suggestion the
   * moment someone clears the box to retype it, which reads as the form
   * fighting them.
   */
  const effectiveAthleteId = athleteMode === 'existing' ? athleteId : athleteIdTouched ? athleteId : suggestedAthleteId;

  const trimmedAthleteId = effectiveAthleteId.trim();

  // A hand-typed athlete_id that lands on someone already in the roster is the
  // dangerous case: the create route now refuses it, but catching it here
  // names the athlete they would have hit and points at the mode that
  // actually does what they want.
  const collidingAthlete =
    athleteMode === 'new' && trimmedAthleteId && rosterCreatedFor !== trimmedAthleteId
      ? rosterById.get(trimmedAthleteId)
      : undefined;

  /**
   * Someone already on the roster under this name.
   *
   * THIS is the duplicate that matters, and it is not the one auto-filling an
   * id solves. Two records can never share an id -- the create route is
   * create-only and the primary key refuses a second row. What nothing
   * prevents is the same CHILD entered twice under two different ids, which
   * leaves one kid holding two sets of sessions, goals and reviews that can
   * never be added together.
   *
   * Auto-filling the id makes that MORE likely, not less: it removes the
   * moment where an admin types ath-001, finds it taken, and thinks "hold on,
   * is this the same kid?". So the suggestion and this check ship together.
   *
   * NAME ONLY, deliberately. Matching on date of birth too would be far more
   * precise, and the roster this page reads comes from the athlete PIN
   * directory -- a credential-adjacent route that was narrowed earlier
   * precisely because it returns every athlete's name. Adding every child's
   * birthday to that payload to sharpen a convenience warning is the wrong
   * trade. A name match is noisier, which is survivable because this warns
   * and never blocks.
   */
  const duplicateAthlete = useMemo(() => {
    const name = athleteFullName.trim().toLowerCase().replace(/\s+/g, ' ');
    if (athleteMode !== 'new' || !name) {
      return undefined;
    }
    return roster.find(
      (athlete) =>
        athlete.full_name.trim().toLowerCase().replace(/\s+/g, ' ') === name
        && athlete.athlete_id !== trimmedAthleteId,
    );
  }, [roster, athleteMode, athleteFullName, trimmedAthleteId]);

  // Once the roster half of the create has been written, the retry only
  // resubmits the sign-in half -- createAthleteRecord is skipped. Editing
  // these fields afterwards would therefore look like a correction and change
  // nothing, and editing the record ID would create a second row and orphan
  // the first, so the whole details block is locked until the id changes.
  const athleteDetailsLocked = Boolean(rosterCreatedFor) && rosterCreatedFor === trimmedAthleteId;

  // Every roster field is `not null` server-side and a blank one comes back as
  // a generic 500, so the submit button stays down until they are all filled.
  const newAthleteReady = Boolean(
    athleteFullName.trim()
    && athleteDob.trim()
    && athleteWeightClass.trim()
    && athleteGymStatus
    && athleteEmergencyContact.trim()
    && athleteCoachId,
  );

  const canSubmitAthlete =
    Boolean(athleteAccountId.trim() && trimmedAthleteId)
    && (athleteMode === 'new' ? newAthleteReady && !collidingAthlete : true);

  /**
   * Which fields are still holding the submit button down, in the order they
   * appear on screen.
   *
   * The button is gated on EIGHT conditions and used to just grey out. An
   * admin filled in what looked like the whole form, found the button dead,
   * and had nothing to work from -- reported as "it won't let me save", which
   * is exactly what it looks like from the outside. A disabled control that
   * cannot say why is a dead end, and this form is the one a gym uses to
   * onboard its first athlete.
   *
   * Named after the labels on the fields rather than the state variables, so
   * the sentence points at something the reader can see.
   */
  const missingAthleteFields = useMemo(() => {
    const missing: string[] = [];
    if (athleteMode === 'new') {
      if (!athleteFullName.trim()) missing.push('Full name');
      if (!athleteDob.trim()) missing.push('Date of birth');
      if (!athleteWeightClass.trim()) missing.push('Weight class');
      if (!athleteGymStatus) missing.push('Gym status');
      if (!athleteEmergencyContact.trim()) missing.push('Emergency contact note');
      if (!athleteCoachId) missing.push('Coach');
    }
    if (!trimmedAthleteId) missing.push('Athlete record ID');
    if (!athleteAccountId.trim()) missing.push('Sign-in ID');
    return missing;
  }, [
    athleteMode, athleteFullName, athleteDob, athleteWeightClass, athleteGymStatus,
    athleteEmergencyContact, athleteCoachId, trimmedAthleteId, athleteAccountId,
  ]);

  // A parent invite is not submittable until the athlete it links to has been
  // chosen. The server refuses the role without one, and an account created
  // half way is the exact failure this form exists to prevent.
  const inviteReady =
    Boolean(inviteEmail.trim())
    && (inviteRole !== 'parent'
      || Boolean(
        !parentInviteBlockedReason && guardianFullName.trim() && guardianAthleteId && guardianRelationship,
      ));

  // The member this address already belongs to, as the list read it. Only a
  // hint: the server's answer is what decides (see pendingRoleChange).
  const inviteExistingMember = (() => {
    const wanted = inviteEmail.trim().toLowerCase();
    if (!wanted) return null;
    return members.find((member) => member.login_email?.trim().toLowerCase() === wanted) ?? null;
  })();
  const inviteChangeableRoles = STAFF_ROLES.map((option) => option.value as string);
  // A role an invite cannot change (gym admin, board, an athlete's PIN login):
  // say so rather than promise a change the server refuses.
  const inviteCannotChangeRole = Boolean(
    inviteExistingMember
      && inviteExistingMember.role !== inviteRole
      && (!inviteChangeableRoles.includes(inviteExistingMember.role) || inviteExistingMember.auth_provider === 'ppbf_local'),
  );

  async function inviteStaff(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingRoleChange) return;
    setError('');
    setNotice('');
    // Named from the list first, with no request sent.
    if (inviteExistingMember && inviteExistingMember.role !== inviteRole && !inviteCannotChangeRole) {
      setPendingRoleChange({ email: inviteEmail.trim(), role: inviteRole, fromRole: inviteExistingMember.role });
      return;
    }
    await submitInvite(null);
  }

  async function submitInvite(confirmRoleChangeFrom: string | null) {
    setPendingRoleChange(null);
    setError('');
    setNotice('');
    setBusy(true);

    const email = inviteEmail.trim();
    const linkedAthleteName = guardianAthleteId
      ? rosterById.get(guardianAthleteId)?.full_name || guardianAthleteId
      : '';

    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/staff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          login_email: email,
          role: inviteRole,
          ...(confirmRoleChangeFrom ? { confirm_role_change_from: confirmRoleChangeFrom } : {}),
          ...(inviteRole === 'parent'
            ? {
                guardian: {
                  athlete_id: guardianAthleteId,
                  full_name: guardianFullName.trim(),
                  relationship_to_athlete: guardianRelationship,
                },
              }
            : {}),
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        code?: string;
        current_role?: string;
        invited?: boolean;
      };
      // The server found a role change this page did not know about: name it, send nothing more.
      if (response.status === 409 && payload.code === 'ROLE_CHANGE_UNCONFIRMED' && payload.current_role) {
        setPendingRoleChange({ email, role: inviteRole, fromRole: payload.current_role });
        return;
      }
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not add that person');
      }

      // They have a login at another gym: asked, not added (OD-2026-12-31-001).
      if (payload.invited) {
        setNotice(`${email} already has a login, so they have been asked to join your gym as a ${roleLabel(inviteRole)}. They are not in your gym until they accept. Tell them to sign in and press the gym's name at the top of the page.`);
        setInviteEmail('');
        setAskedCount((count) => count + 1);
        return;
      }

      // Naming the child back is the check on the one mistake this form can
      // make that nobody else would catch: linking a guardian to the wrong
      // athlete.
      // The sign-in sentence comes from the credential policy, not from this
      // page's memory of it. Every role this form can invite signs in with an
      // emailed link today; the Microsoft branch survives so the sentence
      // stays right if a Microsoft-credential role ever becomes invitable.
      const signInSentence =
        requiredCredentialFor({ role: inviteRole as PilotRole }) === 'magic_link'
          ? `They sign in with an email link: on the login page they enter ${email} and the link arrives in their inbox. No Microsoft account is needed.`
          : 'They must also be a guest in the PPBF Microsoft tenant before they can sign in.';
      setNotice(
        inviteRole === 'parent'
          ? `${email} is now a guardian of ${linkedAthleteName} and will see that athlete and no one else. ${signInSentence}`
          : `${email} is now a ${roleLabel(inviteRole)} in your gym. ${signInSentence}`,
      );
      setInviteEmail('');
      setGuardianFullName('');
      setGuardianAthleteId('');
      await load();
      setTab('people');
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : 'Could not add that person');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Detaches a guardian from one athlete. The server refuses to remove the
   * last link an account holds, so this cannot be the step that leaves a
   * family with an account that signs in and shows them nothing. It also
   * refuses while that guardian's media consent for that athlete stands
   * withdrawn -- removing the link would drop the withdrawal out of the
   * consent check rather than reverse it. Both refusals arrive as a 403 with
   * the server's own wording, which is shown verbatim below; neither is
   * re-stated here, so the two cannot drift apart.
   */
  async function removeGuardianLink(accountId: string, athleteId: string, athleteName: string) {
    setBusy(true);
    setError('');
    setNotice('');

    try {
      let response: Response | null = null;
      let payload: { ok?: boolean; error?: string } | null = null;
      try {
        response = await fetch(`${apiBase()}/api/pilot/admin/staff`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ account_id: accountId, athlete_id: athleteId }),
        });
        payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      } catch {
        // No answer reached this page: handled below as a lost reply.
      }

      if (response && payload !== null && !response.ok) {
        // An answered refusal, in the server's own words, as before.
        setError(payload.error || 'Could not remove that guardian link');
        return;
      }

      if (!response || payload === null || !payload.ok) {
        /* A LOST REPLY (ADMINRECS-1, 32B-F4): no answer, or one that could not
           be read, so whether the link was removed is not known. Read the list
           again (keeping what is on screen if that read fails too) and say what
           the record shows, not that this press did it: another admin may have. */
        setNotice('Not known whether the link was removed. Reading the list again…');
        const reread = await load(true);
        setNotice('');
        if (reread === null) {
          setError(`Still not known whether ${personLabel(accountId)}'s link to ${athleteName} was removed: the list could not be read.`);
        } else if (reread.some((link) => link.account_id === accountId && link.athlete_id === athleteId)) {
          setError(`The record still shows ${personLabel(accountId)} linked to ${athleteName}: not removed.`);
        } else {
          setNotice(`The record shows ${personLabel(accountId)} no longer linked to ${athleteName}.`);
        }
        return;
      }

      setPendingUnlink(null);
      /* Said only once the re-read agrees (GUARDREC-1, 8A-F3): one login can
         hold two guardian records, and the removal takes every link it holds
         to this athlete; a link still listed means someone linked them again
         meanwhile, and "can no longer see" would be false. With no links in
         the re-read, the notice is the server's answer, as before. */
      const freshLinks = await load();
      if (freshLinks === null) {
        // The removal was saved, but the list could not be read back, so
        // nothing here can say what they see now (load shows why).
        setNotice(`Removed ${personLabel(accountId)}'s link to ${athleteName}. The list could not be reloaded to confirm it.`);
      } else if (freshLinks.some((link) => link.account_id === accountId && link.athlete_id === athleteId)) {
        setError(`${personLabel(accountId)} can still see ${athleteName}: another guardian record still links them.`);
      } else {
        setNotice(`${personLabel(accountId)} can no longer see ${athleteName}.`);
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * Moves one guardian record, with every child on it, to the parent's new
   * email (OD-2026-09-29-004 R4). The server makes that login if it does not
   * exist, switches the old one off when it has no family left, and refuses
   * anything else with its own wording, shown verbatim.
   */
  async function moveGuardianToEmail(accountId: string, parentId: string) {
    setBusy(true);
    setError('');
    setNotice('');

    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/guardian-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ parent_id: parentId, from_account_id: accountId, to_email: moveEmail.trim() }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        to_account_id?: string;
        old_login_left_gym?: boolean;
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not move that guardian');
      }

      const movedTo = moveEmail.trim();
      setPendingMove(null);
      setMoveEmail('');
      setNotice(
        `Moved to ${movedTo}. Nothing was sent to them: tell the family to ask for a sign-in link at that address.`
        + (payload.old_login_left_gym ? ' The old sign-in no longer opens this gym.' : ''),
      );
      await load();
    } catch (moveError) {
      setError(moveError instanceof Error ? moveError.message : 'Could not move that guardian');
    } finally {
      setBusy(false);
    }
  }

  function resetAthleteForm() {
    setAthleteAccountId('');
    setAthleteId('');
    // Back to untouched, so the next athlete gets a fresh suggestion rather
    // than an empty box -- the roster has just grown by one, so the suggestion
    // has moved on too.
    setAthleteIdTouched(false);
    setAthleteFullName('');
    setAthleteDob('');
    setAthleteWeightClass('');
    setAthleteGymStatus(GYM_STATUS_OPTIONS[0].value);
    setAthleteEmergencyContact('');
    setAthleteCoachId('');
    setRosterCreatedFor('');
  }

  /**
   * Writes the pilot.athletes row. The validator rejects the payload outright
   * if any key is absent or extra, so all eight fields are sent every time and
   * none of them may be blank -- the form enforces that client-side because a
   * blank one comes back as an opaque 500, not a field-level complaint. The
   * row's created_at and updated_at are the server's clock, so neither is sent.
   */
  async function createAthleteRecord(recordId: string) {
    const response = await fetch(`${apiBase()}/api/pilot/athletes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        athlete_id: recordId,
        full_name: athleteFullName.trim(),
        dob: athleteDob.trim(),
        weight_class: athleteWeightClass.trim(),
        gym_status: athleteGymStatus,
        emergency_contact: athleteEmergencyContact.trim(),
        active_flag: true,
        coach_id: athleteCoachId,
      }),
    });

    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };

    if (!response.ok || !payload.ok) {
      // 409 here is the opposite complaint to the 404 the account step can
      // raise, and the fix is the opposite too, so it must not read as the
      // same failure. Nothing was written -- the id belongs to someone else.
      if (response.status === 409) {
        throw new Error(
          `Athlete record "${recordId}" already exists in your gym. Nothing was changed. If that is this same athlete and they only need a login, switch to “Already on the roster”; otherwise give this athlete a different record ID.`,
        );
      }
      throw new Error(payload.error || 'Could not create that athlete record');
    }
  }

  async function addAthlete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);

    const accountId = athleteAccountId.trim();
    // The EFFECTIVE id, not the raw state. Until the admin edits the field it
    // shows the suggested next ath-NNN while `athleteId` is still empty, so
    // submitting the raw value here would post an empty athlete_id against a
    // form that visibly reads ath-005. Same value the button gated on.
    const recordId = trimmedAthleteId;

    // Pin a suggested id before anything is written. While untouched, the
    // field is DERIVED from the roster, and the failure path below reloads the
    // roster -- which by then holds this very record. The suggestion moves on
    // to the next number, the field stops matching rosterCreatedFor, the lock
    // lets go, and the retry writes a second record for the same child. Pinned,
    // the field keeps the id that was written and the retry links that record.
    if (athleteMode === 'new' && !athleteIdTouched) {
      setAthleteId(recordId);
      setAthleteIdTouched(true);
    }

    // Tracked locally as well as in state because the catch below runs before
    // React has applied setRosterCreatedFor, and it needs to know whether the
    // roster half of the work survived the failure.
    let recordExists = athleteMode === 'existing' || rosterCreatedFor === recordId;

    try {
      // Step one, and only for a genuinely new athlete: the roster record the
      // account has to point at. Skipped on a retry that already got this far.
      if (!recordExists) {
        await createAthleteRecord(recordId);
        setRosterCreatedFor(recordId);
        recordExists = true;
      }

      const createResponse = await fetch(`${apiBase()}/api/pilot/admin/athlete-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId, athlete_id: recordId }),
      });

      const createPayload = (await createResponse.json().catch(() => ({}))) as { ok?: boolean; error?: string; activation_code?: string; expires_at?: string };
      if (!createResponse.ok || !createPayload.ok) {
        // The original bug's error message, reached now only when linking to a
        // record that is supposed to already exist. Say which id was missing
        // and which mode creates it, rather than repeating the bare server text.
        if (createResponse.status === 404) {
          throw new Error(
            `No athlete record "${recordId}" in your gym, so there is nothing to attach a login to. Switch to “New to the gym” to create the record and the sign-in together.`,
          );
        }
        throw new Error(createPayload.error || 'Could not create that athlete account');
      }

      // The account now exists server-side regardless of what happens next,
      // so the form must not stay primed to resubmit the same account_id/
      // athlete_id -- that would just hit "Account already exists" on retry.
      const createdAccountId = accountId;
      resetAthleteForm();

      // The account remains inactive until this one-time code is redeemed.
      if (!createPayload.activation_code || !createPayload.expires_at) throw new Error('Account was created but no activation code was returned');
      setCreatedAthlete({
        accountId: createdAccountId,
        activationCode: createPayload.activation_code,
        expiresAt: createPayload.expires_at,
        athleteId: recordId,
      });

      await load();
      setTab('people');
    } catch (addError) {
      const message = addError instanceof Error ? addError.message : 'Could not add that athlete';

      // A roster record may have been written before this failure, so reload
      // before reporting it -- otherwise “Already on the roster” goes on
      // insisting the gym has no athlete records while the banner below says
      // one was just saved. load() clears the error first, hence setError
      // after it.
      if (athleteMode === 'new' && recordExists) {
        await load();
      }

      // Half-done is the confusing state to land in, so say so outright: the
      // roster record is saved and resubmitting will not duplicate it, only
      // the sign-in still needs fixing.
      setError(
        athleteMode === 'new' && recordExists
          ? `${message} The roster record for “${athleteFullName.trim() || recordId}” was saved and its details are now locked — correct the sign-in ID and submit again; it will not be created twice.`
          : message,
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * End every live session for one account, and change nothing else.
   *
   * Deliberately NOT the same act as "Issue New Activation Code" below, and
   * the copy on the control says so: this leaves the credential working, so
   * the person signs straight back in on their own device. Conflating the two
   * is how an admin locks a coach out of the gym for the evening when all
   * they meant to do was clear a tablet.
   */
  async function handleRevokeSessions(accountId: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not sign that account out');
      }
      setRevokeArmedId(null);
      // The next step depends on who it is (UXB-37): a row with the switch is
      // deactivated, an athlete who has activated included (OD-2026-11-19-025);
      // a PIN athlete with no PIN yet has only the activation code.
      const member = members.find((item) => item.account_id === accountId);
      const nextStep = member && member.active_flag && canSwitchSignIn(member)
        ? ' To stop that too, deactivate them.'
        : member?.auth_provider === 'ppbf_local' && member.role === 'athlete'
          ? ' To stop that too, issue a new activation code.'
          : '';
      setNotice(`${personLabel(accountId)} is signed out on every device. Their sign-in still works — they can sign back in.${nextStep}`);
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : 'Could not sign that account out');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Switch a coach, staff, volunteer or activated athlete account off, or
   * back on.
   *
   * Off: every session ends now and sign-in refuses until reactivated (for an
   * athlete, an unredeemed activation code stops working too). On: sign-in
   * works again, nothing else changes. The roster is re-read rather
   * than patched, so the Sign-in badge shows what the server now holds.
   */
  async function handleSetAccountActive(accountId: string, activeFlag: boolean) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/deactivate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId, active_flag: activeFlag }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || (activeFlag ? 'Could not reactivate that account' : 'Could not deactivate that account'));
      }
      setDeactivateArmedId(null);
      setNotice(
        activeFlag
          ? `${personLabel(accountId)} is active again and can sign in.`
          : `${personLabel(accountId)} is deactivated: signed out on every device, and sign-in is refused until you reactivate them.`,
      );
      // The re-read also drops anything armed on a row that no longer offers
      // it (rowStillOffers), e.g. an Issue New Activation Code armed before
      // this athlete was switched off.
      await load();
    } catch (statusError) {
      const message = statusError instanceof Error ? statusError.message : 'Could not change that account';
      // An athlete's switch is refused when their PIN was reset after this
      // page loaded (409, OD-2026-11-19-025): re-read so the row stops
      // offering a switch the server refuses, then say why. load() clears
      // the banner, so the refusal is set after it. A staff refusal is as before.
      if (members.find((item) => item.account_id === accountId)?.role === 'athlete') {
        await load();
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Reset Microsoft Sign-In: POST /api/pilot/admin/accounts/microsoft-unbind.
   * `cleared` false means no Microsoft account was linked, and the server
   * wrote nothing; anything but a boolean is said to be unknown, not guessed.
   */
  async function handleResetMicrosoft(accountId: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/microsoft-unbind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; cleared?: unknown };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not reset that Microsoft sign-in');
      }
      setResetArmedId(null);
      const who = personLabel(accountId);
      setNotice(
        payload.cleared === true
          ? `${who}'s Microsoft sign-in is reset. They are signed out on every device, and nothing is linked until they next sign in with Microsoft.`
          : payload.cleared === false
            ? `${who} had no Microsoft account linked, so nothing changed.`
            : `The reset for ${who} was accepted, but the answer did not say whether a Microsoft account was linked.`,
      );
      await load();
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Could not reset that Microsoft sign-in');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Clear Labelling PIN: DELETE /api/pilot/teach-shadow/labeller-pin. Nothing
   * on the roster shows a PIN, so there is nothing to re-read.
   */
  async function handleClearLabellingPin(accountId: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/teach-shadow/labeller-pin`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; cleared?: unknown };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not clear that labelling PIN');
      }
      setClearPinArmedId(null);
      const who = personLabel(accountId);
      setNotice(
        payload.cleared === true
          ? `${who}'s labelling PIN is cleared. They set a new one themselves on Teach Shadow.`
          : payload.cleared === false
            ? `${who} had no labelling PIN, so nothing changed.`
            : `The clear for ${who} was accepted, but the answer did not say whether there was a PIN.`,
      );
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : 'Could not clear that labelling PIN');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Repair Sign-In: POST /api/pilot/admin/accounts/repair-auth-provider. The
   * roster is re-read, so the row shows what the server now holds.
   */
  async function handleRepairSignIn(accountId: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/repair-auth-provider`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        role?: string;
        login_email?: string;
      };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not repair that sign-in');
      }
      setRepairArmedId(null);
      const who = personLabel(accountId);
      setNotice(
        payload.role && payload.login_email
          ? `${who} can now sign in, ${repairedSignInWords(payload.role, payload.login_email)}.`
          : `${who} can now sign in.`,
      );
      await load();
    } catch (repairError) {
      setError(repairError instanceof Error ? repairError.message : 'Could not repair that sign-in');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Set or clear the name the gym types for a coach or staff member. Blank
   * clears it. The roster is re-read, so the row shows what the server holds.
   */
  async function handleSaveDisplayName(accountId: string, raw: string) {
    const checked = normalizeStaffDisplayName(raw);
    if (!checked.ok) {
      setNameError(checked.error);
      return;
    }
    setBusy(true);
    setNotice('');
    setError('');
    setNameError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/staff`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId, display_name: checked.name ?? '' }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not save that name');
      }
      setNameEditId(null);
      setNameDraft('');
      setNotice(
        checked.name
          ? `Saved the name "${checked.name}" for ${personLabel(accountId)}.`
          : `Cleared the name for ${personLabel(accountId)}.`,
      );
      await load();
    } catch (saveError) {
      setNameError(saveError instanceof Error ? saveError.message : 'Could not save that name');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Revoke the old credential and sessions, then issue a fresh one-time code.
   */
  async function handleResetToStartingPin(accountId: string) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/pin-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ account_id: accountId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; activation_code?: string; expires_at?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not reset that PIN');
      }
      if (!payload.activation_code || !payload.expires_at) throw new Error('Reset succeeded but no activation code was returned');
      setCreatedAthlete({
        accountId,
        activationCode: payload.activation_code,
        expiresAt: payload.expires_at,
        athleteId: members.find((member) => member.account_id === accountId)?.athlete_id ?? null,
      });
      setNotice(`${personLabel(accountId)} is inactive until the new one-time activation code is redeemed.`);
      await load();
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Could not reset that PIN');
    } finally {
      setBusy(false);
    }
  }

  /* The parts of the page, drawn once and laid out by whichever look is on. */
  const intro = (
    <>
      Add coaches and staff, and create athlete sign-ins. A volunteer&rsquo;s sign-in is given here;
      their volunteer record is kept on <Link href="/admin/volunteer-management" className="underline">Volunteers</Link>.
      {organizationName && (
        <>
          {' '}Gym: <span className="t-data text-[color:var(--bone-100)]">{organizationName}</span>
        </>
      )}
    </>
  );
  const deskLinks = (
    <>
      {/* Board members are appointed to a seat, not added to the gym
          roster, so the two surfaces are separate. Only an
          organization admin reaches this markup -- a platform owner is
          shown WrongRoleNotice before the console renders. */}
      <Link href="/admin/board-seats" className="btn btn--ghost">
        Board Seats
      </Link>
      <Link href="/admin" className="btn btn--ghost">
        Capabilities
      </Link>
      {/* What is left before the gym's first class (lane AS-10, OFF-09). */}
      <Link href="/admin/setup" className="btn btn--ghost">
        Gym Setup
      </Link>
    </>
  );
  const officePages = (
    <nav aria-label="Office pages" className="mt-[var(--s5)] flex flex-wrap gap-x-[var(--s6)] gap-y-[var(--s4)]">
      {OFFICE_PAGES.map((section, index) => (
        <div key={section.label} role="group" aria-labelledby={`office-pages-${index}`}>
          <h2 id={`office-pages-${index}`} className="t-eyebrow">{section.label}</h2>
          <ul className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
            {section.links.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="btn btn--ghost">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <ul className="flex basis-full flex-wrap gap-[var(--s3)]">
        {OFFICE_PAGES_UNSECTIONED.map((link) => (
          <li key={link.href}>
            <Link href={link.href} className="btn btn--ghost">
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
  const work = (
      <>
        {/* The plaintext code is intentionally shown once. */}
        {createdAthlete && (
          <section className={desk ? s.slip : 'frame'}>
            <span className="rivet rivet--tl" />
            <span className="rivet rivet--tr" />
            <span className="rivet rivet--bl" />
            <span className="rivet rivet--br" />
            <div className="frame-in mat-leather p-[var(--s5)]">
              <div className="flex flex-wrap items-start justify-between gap-[var(--s3)]">
                <div>
                  <h2 ref={slipHeading} tabIndex={-1} className="t-command" style={{ fontSize: 'var(--t-lg)', scrollMarginTop: 'min(280px, 40vh)' }}>Activation code for {personLabels.get(createdAthlete.accountId)
                    // A login just made is not on the member list this page holds yet.
                    ?? (rosterById.get(createdAthlete.athleteId ?? '')?.full_name?.trim() || 'this athlete')}</h2>
                  <p className="t-body mt-[var(--s2)]">
                    Tell them these two things. They will have to choose their own PIN the first time they sign in, and
                    you will never see what they pick.
                  </p>
                </div>
                <button type="button" onClick={() => setCreatedAthlete(null)} className="btn btn--ghost">
                  Done
                </button>
              </div>

              <dl data-own={desk ? true : undefined} className="mt-[var(--s4)] grid gap-[var(--s3)] sm:grid-cols-2">
                <div className="mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)]">
                  <dt className="t-label">Sign-in ID</dt>
                  <dd className="t-data t-data--lg mt-[var(--s2)]">{createdAthlete.accountId}</dd>
                </div>
                <div className="mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)]">
                  <dt className="t-label">One-time activation code</dt>
                  <dd className="t-data t-data--lg mt-[var(--s2)] tracking-[0.2em]">{createdAthlete.activationCode}</dd>
                </div>
              </dl>

              <p className="t-muted mt-[var(--s3)]">
                This code is shown only once and expires {formatGymDateTime(createdAthlete.expiresAt) ?? 'at the stated expiry time'}. The athlete stays inactive until they redeem it and choose their own PIN.
              </p>

              {createdAthlete.athleteId && (
                <CodeNextSteps
                  key={createdAthlete.athleteId}
                  athleteId={createdAthlete.athleteId}
                  onAddGuardian={() => {
                    // A fresh guardian invite for this athlete. Nothing armed or
                    // typed earlier for someone else carries over: a role change
                    // left armed would send under its old words (AS10-1 review).
                    // The code stays on screen above until Done.
                    setPendingRoleChange(null);
                    setInviteEmail('');
                    setGuardianFullName('');
                    setGuardianRelationship(GUARDIAN_RELATIONSHIPS[0].value);
                    setInviteRole('parent');
                    setGuardianAthleteId(createdAthlete.athleteId ?? '');
                    setTab('invite-staff');
                  }}
                />
              )}
            </div>
          </section>
        )}

        {error && (
          <div role="alert" className="alert alert--warning">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-msg">{error}</p>
            </div>
          </div>
        )}
        {notice && (
          <div className="alert alert--success">
            <span className="alert-icon" aria-hidden="true">✓</span>
            <div className="alert-body">
              <p className="alert-msg">{notice}</p>
            </div>
          </div>
        )}

        <nav
          data-own={desk ? true : undefined}
          className={desk ? s.tabs : 'mat-leather flex flex-wrap gap-[var(--s2)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s2)]'}
        >
          {([
            ['people', `Everyone${members.length ? ` (${members.length})` : ''}`],
            ['invite-staff', 'Add Coach, Staff Or Guardian'],
            ['add-athlete', 'Add Athlete'],
          ] as Array<[Tab, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              aria-current={desk && tab === key ? 'true' : undefined}
              className={desk ? s.tab : `min-h-[44px] flex-1 rounded-[var(--r-md)] border px-[var(--s4)] text-[length:var(--t-sm)] font-bold uppercase tracking-[0.1em] transition ${
                tab === key
                  ? 'border-[color:var(--brass-700)] bg-[var(--accent-strong)] text-[color:var(--accent-ink)]'
                  : 'border-transparent bg-transparent text-[color:var(--bone-300)] hover:border-[color:var(--brass-700)]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === 'people' && (
          <section className="space-y-4">
            {/* Accounts provisioned before a guardian link was mandatory. They
                sign in and see nothing, and nothing else in the product says
                so. */}
            {strandedGuardians.length > 0 && (
              <div className="rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] p-[var(--s4)]">
                <p className="text-[length:var(--t-sm)] font-bold text-[color:var(--restricted-ink)]">
                  ▲ {strandedGuardians.length} guardian{strandedGuardians.length === 1 ? '' : 's'} linked to no athlete
                </p>
                <p className="t-body mt-[var(--s2)]">
                  Signed in, {strandedGuardians.length === 1 ? 'this account shows' : 'these accounts show'} no
                  children at all. Ask the guardian which email address this login uses, then add that same address
                  again on “Add Coach, Staff Or Guardian” (a different one makes a second login), choose Parent /
                  Guardian, and name their athlete.
                  {/* staffProvisioning refuses an address held by a ppbf_local login.
                      Said only where the row draws Repair Sign-In. */}
                  {microsoftSession && strandedGuardians.some(canRepairSignIn)
                    && ' A login marked “Cannot sign in: old PIN login” needs Repair Sign-In on its row first.'}
                </p>
                <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
                  {strandedGuardians.map((guardian) => (
                    <li key={guardian.account_id} className="t-data truncate">
                      {personLabel(guardian.account_id)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {members.some((member) => member.role === 'parent') && !guardianLinksAvailable && (
              <p
                role="status"
                className="mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]"
              >
                Guardian links could not be read, so this list cannot say which children each Parent / Guardian sees.
                Reload the page to try again.
              </p>
            )}

            {/* Always mounted, so a screen reader hears the sentence arrive. */}
            <p
              role="status"
              className={rosterNoticeShown
                ? 'mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]'
                : 'sr-only'}
            >
              {rosterNoticeShown
                ? 'The athlete roster could not be read, so athlete rows offer no new activation code, sign-out, deactivate, reactivate or Microsoft sign-in reset. Reload the page to try again.'
                : ''}
            </p>

            {pendingAthletes.length > 0 && (
              <div className="mat-leather--raised rounded-[var(--r-md)] border border-[color:var(--restricted)] p-[var(--s4)]">
                <p className="flex flex-wrap items-center gap-[var(--s3)]">
                  <span className="badge badge--restricted"><i>▲</i>{pendingAthletes.length} Pending</span>
                  <span className="text-[length:var(--t-sm)] font-bold text-[color:var(--bone-100)]">
                    {pendingAthletes.length === 1 ? 'athlete cannot' : 'athletes cannot'} sign in yet
                  </span>
                </p>
                <p className="t-body mt-[var(--s2)]">
                  Give them their sign-in ID and one-time activation code.
                  {rosterAvailable && ' If they have forgotten where they are, “Issue New Activation Code” revokes the old credential and sessions.'}
                </p>
              </div>
            )}

            <div className={desk ? s.roster : 'frame'}>
              <span className="rivet rivet--tl" />
              <span className="rivet rivet--tr" />
              <span className="rivet rivet--bl" />
              <span className="rivet rivet--br" />
              {/* The roster is THE office table, and it was a <ul>: a stack of
                  rows with hand-rolled dividers, the one list in the building
                  that most obviously wants ruling. .ledger on .mat-paper is
                  what an office keeps a register on. .pap rides along because
                  .mat-paper restates the t-* inks for a light ground and .pap
                  restates the .empty ones, and the empty roster lives here. */}
              <div className={desk ? undefined : 'frame-in mat-paper pap'}>
              {loading ? (
                <p className="t-body p-[var(--s5)]">Loading your gym roster...</p>
              ) : members.length === 0 && !membersAvailable ? (
                <p className="t-body p-[var(--s5)]">
                  The gym roster could not be loaded, so this is not a list of who is in your gym.
                </p>
              ) : members.length === 0 ? (
                /* "Nobody here yet" is the empty state ROOM-PURPOSE-DNA names
                   for this room by name, and it was hand-rolled in raw
                   utilities while seventeen sibling pages used .empty. It is on
                   the system now, and it carries the invite button the DNA also
                   names -- an empty roster that only tells you to go and do it
                   somewhere else is not a front desk. */
                <div className="empty">
                  <div className="empty-glyph" aria-hidden="true">⌾</div>
                  <div className="empty-title">Nobody here yet.</div>
                  <p className="empty-msg">
                    Start by adding a coach, or create your first athlete account.
                  </p>
                  <div className="empty-action">
                    <button type="button" onClick={() => setTab('invite-staff')} className="btn">
                      Add A Coach Or Guardian
                    </button>
                    <button type="button" onClick={() => setTab('add-athlete')} className="btn btn--ghost">
                      Add An Athlete
                    </button>
                  </div>
                </div>
              ) : (
                <>
                <div className="flex flex-wrap items-end gap-[var(--s4)] p-[var(--s4)]">
                  <div className="field">
                    <label htmlFor="roster-find" className="t-label">
                      Find a person
                    </label>
                    <input
                      id="roster-find"
                      type="search"
                      value={rosterFind}
                      onChange={(event) => setRosterFind(event.target.value)}
                      placeholder="Name, email or sign-in ID"
                      className="input"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="roster-role" className="t-label">
                      Role
                    </label>
                    <select
                      id="roster-role"
                      value={rosterRole}
                      onChange={(event) => setRosterRole(event.target.value)}
                      className="select"
                    >
                      <option value="all">All roles</option>
                      {rosterRoleOptions.map((label) => (
                        <option key={label} value={label}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {/* The scroller is a child of .frame-in, which sets
                   overflow:hidden unlayered -- a layered overflow-x utility on
                   the same element would never win. */}
                {/* In the new look the same table is a rack of time cards (FrontDesk.module.css). Its roles are
                    written out because a browser drops them from a table that is not laid out as one. */}
                <div className={desk ? undefined : 'overflow-x-auto'}>
                <table role="table" className={desk ? s.rack : 'ledger'}>
                  {/* The caption is as wide as the table, and the table scrolls
                     inside this box at phone widths, so the title was cut off
                     at the screen edge (#1482 item 5). The text stays put while
                     the table scrolls under it, and wraps to the visible width. */}
                  <caption className="text-left">
                    {/* A narrowed list says so: it is not everyone in the gym. */}
                    <span className="sticky left-0 inline-block max-w-[calc(100vw-5rem)]">
                      {!rosterNarrowed
                        ? 'Everyone in this gym'
                        : `Showing ${matchingIds.size} of ${members.length}${
                          keptOpenCount > 0
                            ? `, and ${keptOpenCount} kept in view until what is open on ${keptOpenCount === 1 ? 'it' : 'them'} is confirmed or cancelled`
                            : ''}`}
                    </span>
                  </caption>
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">Person</th>
                      <th role="columnheader" scope="col">Role</th>
                      <th role="columnheader" scope="col">Sign-in</th>
                      <th role="columnheader" scope="col">Sees</th>
                      <th role="columnheader" scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                  {matchingIds.size === 0 && (
                    <tr role="row" data-paper={desk ? true : undefined}>
                      <td role="cell" colSpan={5}>
                        {rosterRole === 'all'
                          ? 'No one on the roster matches. Clear the box to see everyone.'
                          : 'No one on the roster matches. Clear the box or choose All roles.'}
                      </td>
                    </tr>
                  )}
                  {shownMembers.map((member) => {
                    const isGuardian = member.role === 'parent';
                    const memberLinks = guardianLinksByAccount.get(member.account_id) || [];
                    const linkCount = !isGuardian ? null : guardianLinksAvailable ? memberLinks.length : null;
                    const status = signInStatus(member, linkCount, microsoftSession);
                    const isDeactivatable = canSwitchSignIn(member);
                    const isSwitchedOff = isSwitchedOffRow(member);
                    // Without the roster an athlete row cannot say who it is,
                    // so it offers no new code, sign-out, deactivate, reactivate or Microsoft reset.
                    const unidentified = member.role === 'athlete' && !rosterAvailable;

                    return (
                      <tr key={member.account_id} role="row" data-paper={desk ? true : undefined}>
                        <td role="cell" data-what="Person">
                          <span className="font-bold">{personLabel(member.account_id)}</span>
                          {canCarryStaffDisplayName(member.role) && (
                            <div className="mt-[var(--s1)] text-[length:var(--t-xs)]">
                              {nameEditId === member.account_id ? (
                                <div className="flex flex-wrap items-end gap-[var(--s2)]">
                                  <div className="flex flex-col">
                                    <label htmlFor={`staff-name-${member.account_id}`}>
                                      Name for {personLabel(member.account_id)}
                                    </label>
                                    <input
                                      id={`staff-name-${member.account_id}`}
                                      type="text"
                                      value={nameDraft}
                                      maxLength={STAFF_DISPLAY_NAME_MAX * 2}
                                      // Opened by Set/Edit Name, which leaves the page as it is replaced.
                                      autoFocus
                                      aria-describedby={`staff-name-help-${member.account_id}${nameError ? ` staff-name-error-${member.account_id}` : ''}`}
                                      aria-invalid={nameError ? true : undefined}
                                      onChange={(event) => { setNameDraft(event.target.value); setNameError(''); }}
                                      className="input"
                                    />
                                    <span id={`staff-name-help-${member.account_id}`}>
                                      The name only, for example Jordan Smith, without &ldquo;Coach&rdquo;.
                                      Leave it empty to clear it.
                                    </span>
                                    {nameError && (
                                      <span id={`staff-name-error-${member.account_id}`} role="alert" className="font-bold">
                                        {nameError}
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleSaveDisplayName(member.account_id, nameDraft)}
                                    className="btn px-[var(--s4)] text-[length:var(--t-xs)] disabled:opacity-50"
                                  >
                                    Save Name
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => { setNameEditId(null); setNameDraft(''); setNameError(''); }}
                                    className="btn--lever disabled:opacity-50"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <div className="flex flex-wrap items-center gap-[var(--s2)]">
                                  <span>
                                    {member.staff_display_name ? (
                                      <>
                                        Name: <span className="font-bold">{member.staff_display_name}</span>
                                      </>
                                    ) : (
                                      'No name typed yet.'
                                    )}
                                  </span>
                                  {microsoftSession ? (
                                    <button
                                      type="button"
                                      // One row edits at a time: opening a second would drop the first draft.
                                      disabled={busy || nameEditId !== null}
                                      onClick={() => {
                                        setNameEditId(member.account_id);
                                        setNameDraft(member.staff_display_name ?? '');
                                        setNameError('');
                                      }}
                                      className="btn--lever disabled:opacity-50"
                                    >
                                      {member.staff_display_name ? 'Edit Name' : 'Set Name'}
                                    </button>
                                  ) : (
                                    <span>Sign in with Microsoft to set a name.</span>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td role="cell" data-what="Role">{roleLabel(member.role)}</td>
                        <td role="cell" data-what="Sign-in">
                          <span
                            className={`badge ${
                              status.tone === 'ok' ? 'badge--cleared' : 'badge--restricted'
                            }`}
                          >
                            <i>{status.tone === 'ok' ? '✓' : '▲'}</i>
                            {status.label}
                          </span>
                        </td>
                        <td role="cell" data-what="Sees">
                          {/* Exactly which children this adult can open. A
                              guardian row without it says nothing about the
                              only thing the account does. */}
                          {!isGuardian && <span aria-hidden="true">—</span>}
                          {isGuardian && guardianLinksAvailable && memberLinks.length > 0 && (
                            <ul className="space-y-[var(--s1)]">
                              {/* One line per CHILD: a login holding two guardian
                                  records linked to the same child would otherwise
                                  list it twice, and one Remove takes both links
                                  (GUARDREC-1, 8A-F3). */}
                              {memberLinks
                                .filter((link, index, all) => all.findIndex((other) => other.athlete_id === link.athlete_id) === index)
                                .map((link) => {
                                const confirming =
                                  pendingUnlink?.accountId === member.account_id
                                  && pendingUnlink?.athleteId === link.athlete_id;

                                return (
                                  <li
                                    key={link.athlete_id}
                                    className="flex flex-wrap items-center gap-[var(--s2)]"
                                  >
                                    <span>
                                      {link.link_ended ? 'Link ended at 18:' : 'Sees'}{' '}
                                      <span className="font-bold">{link.athlete_full_name}</span>{' '}
                                      ({link.relationship_to_athlete})
                                    </span>
                                    {/* No Remove on a link that ended at 18
                                        (ADMINRECS-1, 32B-F3, Overwatch's
                                        ruling: "Leave the button out on an
                                        ended link"). For a guardian whose
                                        only child it is the server refuses it
                                        (staffProvisioning.ts); the ruling
                                        leaves it out on every ended link,
                                        and the server rule is unchanged. */}
                                    {link.link_ended ? null : confirming ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void removeGuardianLink(
                                              member.account_id,
                                              link.athlete_id,
                                              link.athlete_full_name,
                                            )
                                          }
                                          className="btn btn--danger px-[var(--s4)] text-[length:var(--t-xs)] disabled:opacity-50"
                                        >
                                          Confirm Remove
                                        </button>
                                        {/* .btn--ghost is bone text on a
                                            translucent black wash, tuned for
                                            leather; the register is paper now
                                            and a lever carries its own dark
                                            surface. */}
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => setPendingUnlink(null)}
                                          className="btn--lever disabled:opacity-50"
                                        >
                                          Keep
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          setPendingUnlink({
                                            accountId: member.account_id,
                                            athleteId: link.athlete_id,
                                          })
                                        }
                                        className="btn--lever disabled:opacity-50"
                                      >
                                        Remove
                                      </button>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}

                          {/* One mover per guardian record: a parent who changed
                              their email keeps the same record, children and
                              consents, on a new login. */}
                          {isGuardian && guardianLinksAvailable
                            && [...new Set(memberLinks.map((link) => link.parent_id))].map((parentId) => (
                              <div key={parentId} className="mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s2)]">
                                {pendingMove?.accountId === member.account_id && pendingMove.parentId === parentId ? (
                                  <>
                                    <label className="flex flex-col">
                                      <span className="text-[length:var(--t-xs)]">New email</span>
                                      <input
                                        type="email"
                                        value={moveEmail}
                                        onChange={(event) => setMoveEmail(event.target.value)}
                                        className="input"
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      disabled={busy || !moveEmail.trim()}
                                      onClick={() => void moveGuardianToEmail(member.account_id, parentId)}
                                      className="btn btn--danger px-[var(--s4)] text-[length:var(--t-xs)] disabled:opacity-50"
                                    >
                                      Confirm Move
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => { setPendingMove(null); setMoveEmail(''); }}
                                      className="btn--lever disabled:opacity-50"
                                    >
                                      Keep
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => { setPendingMove({ accountId: member.account_id, parentId }); setMoveEmail(''); }}
                                    className="btn--lever disabled:opacity-50"
                                  >
                                    Move {memberLinks
                                      .filter((link) => link.parent_id === parentId)
                                      .map((link) => link.athlete_full_name)
                                      .join(', ')} To New Email
                                  </button>
                                )}
                              </div>
                            ))}

                          {isGuardian && guardianLinksAvailable && memberLinks.length === 0 && (
                            /* The state itself is on the Sign-in badge
                               ("Linked to no athlete — would see nothing", or
                               "Cannot sign in: old PIN login"), so this line is
                               the repair instruction and takes the register's
                               own ink. --restricted-ink is a light ink for a
                               dark ground and would have vanished on the sheet.
                               An invite refuses an address held by a ppbf_local
                               login (staffProvisioning), so that one is
                               repaired first. */
                            <p className="max-w-[34ch]">
                              {isOldPinLogin(member)
                                ? microsoftSession && canRepairSignIn(member)
                                  ? 'This guardian resolves no children. Use Repair Sign-In first. Then ask them which email address this'
                                    + ' login uses, add that same one on “Add Coach, Staff Or Guardian” and name the athlete.'
                                  : 'This guardian resolves no children.'
                                : 'This guardian resolves no children, so they sign in to an empty page. Ask them which email address this'
                                  + ' login uses, then add that same one on “Add Coach, Staff Or Guardian” and name the'
                                  + ' athlete to repair it.'}
                            </p>
                          )}
                        </td>

                        <td role="cell" data-what="Actions">
                          <div className="flex flex-col items-start gap-[var(--s2)]">
                            {/* Not while a switched-off athlete's row shows
                                Reactivate (OD-2026-11-19-025, Overwatch Q2 A):
                                Reactivate is the way back on. The server still
                                lets the gym admin issue a code. */}
                            {!unidentified && rowStillOffers(member, 'code') && (codeArmedId === member.account_id ? (
                              <>
                                <p className="max-w-[34ch]">
                                  {/* Named as the office knows them: the roster's name for
                                      the athlete record this login holds, else the login id. */}
                                  {member.has_pin
                                    ? `Issues ${personLabel(member.account_id)} a new one-time activation code now. Their PIN stops working and they are signed out on every device until they redeem the new code.`
                                    : `Issues ${personLabel(member.account_id)} a new one-time activation code now. The code issued before stops working.`}
                                </p>
                                <div className="flex flex-wrap gap-[var(--s2)]">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setCodeArmedId(null);
                                      void handleResetToStartingPin(member.account_id);
                                    }}
                                    className="btn btn--danger disabled:opacity-50"
                                  >
                                    Issue The New Code
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setCodeArmedId(null)}
                                    className="btn btn--ghost disabled:opacity-50"
                                  >
                                    {member.has_pin ? 'Keep Their PIN' : 'Keep The Current Code'}
                                  </button>
                                </div>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setCodeArmedId(member.account_id)}
                                className="btn--lever disabled:opacity-50"
                              >
                                Issue New Activation Code
                              </button>
                            ))}

                            {/* Offered on EVERY row, not just the PIN athletes.
                                Until now a staff row had no action at all --
                                an em-dash -- so ending a coach's session was
                                something this console could not do at any
                                weight. The route admits any active member of
                                this organization who is not a platform owner,
                                and that is the set of rows here.

                                Not on a switched-off athlete's row
                                (OD-2026-11-19-025): the switch already ended
                                every session and took the membership off, so
                                the route refuses it, and its "Their sign-in
                                still works" would be false. */}
                            {unidentified || !rowStillOffers(member, 'signOut') ? null : revokeArmedId === member.account_id ? (
                              <>
                                <p className="max-w-[34ch]">
                                  Signs {personLabel(member.account_id)} out on every device now. Their sign-in
                                  still works and they can sign back in — this ends the session,
                                  it does not lock the account.
                                </p>
                                <div className="flex flex-wrap gap-[var(--s2)]">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRevokeSessions(member.account_id)}
                                    className="btn--lever disabled:opacity-50"
                                  >
                                    Sign Them Out
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setRevokeArmedId(null)}
                                    className="btn btn--ghost disabled:opacity-50"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`Sign ${personLabel(member.account_id)} out on every device`}
                                onClick={() => setRevokeArmedId(member.account_id)}
                                className="btn btn--ghost disabled:opacity-50"
                              >
                                Sign Out Everywhere
                              </button>
                            )}

                            {/* Only the rows the server will act on
                                (canSwitchSignIn): coach, staff, volunteer, and
                                an athlete who has activated. Admins, guardians
                                and an athlete awaiting activation have no
                                switch here. */}
                            {isDeactivatable && !unidentified && (
                              isSwitchedOff ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Reactivate ${personLabel(member.account_id)}`}
                                  onClick={() => void handleSetAccountActive(member.account_id, true)}
                                  className="btn--lever disabled:opacity-50"
                                >
                                  Reactivate
                                </button>
                              ) : deactivateArmedId === member.account_id ? (
                                <>
                                  <p className="max-w-[34ch]">
                                    Deactivates {personLabel(member.account_id)} now: signed out on every device, and
                                    their sign-in is refused until you reactivate them. Nothing else about
                                    them changes.
                                  </p>
                                  <div className="flex flex-wrap gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleSetAccountActive(member.account_id, false)}
                                      className="btn btn--danger disabled:opacity-50"
                                    >
                                      Confirm Deactivate
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setDeactivateArmedId(null)}
                                      className="btn btn--ghost disabled:opacity-50"
                                    >
                                      Keep Active
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Deactivate ${personLabel(member.account_id)}`}
                                  onClick={() => setDeactivateArmedId(member.account_id)}
                                  className="btn btn--ghost disabled:opacity-50"
                                >
                                  Deactivate
                                </button>
                              )
                            )}

                            {/* Not on the admin's own row: the route refuses
                                it, and an admin who can sign in is linked. */}
                            {microsoftSession && canResetMicrosoft(member) && !unidentified && ownAccountId !== null
                              && member.account_id !== ownAccountId && (
                              resetArmedId === member.account_id ? (
                                <>
                                  <p className="max-w-[34ch]">
                                    If a Microsoft account is linked to {personLabel(member.account_id)}&apos;s login,
                                    this unlinks it and signs them out on every device. Nothing is linked until they
                                    next sign in with Microsoft.
                                  </p>
                                  <div className="flex flex-wrap gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleResetMicrosoft(member.account_id)}
                                      className="btn btn--danger disabled:opacity-50"
                                    >
                                      Confirm Reset
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setResetArmedId(null)}
                                      className="btn btn--ghost disabled:opacity-50"
                                    >
                                      Keep
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Reset Microsoft sign-in for ${personLabel(member.account_id)}`}
                                  onClick={() => setResetArmedId(member.account_id)}
                                  className="btn btn--ghost disabled:opacity-50"
                                >
                                  Reset Microsoft Sign-In
                                </button>
                              )
                            )}

                            {microsoftSession && canRepairSignIn(member) && (
                              repairArmedId === member.account_id ? (
                                <>
                                  <p className="max-w-[34ch]">
                                    Moves {personLabel(member.account_id)}&apos;s login off the old PIN record, which
                                    signs in athletes only. After this they sign in{' '}
                                    {repairedSignInWords(member.role, (member.login_email ?? '').trim())}.
                                  </p>
                                  <div className="flex flex-wrap gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleRepairSignIn(member.account_id)}
                                      className="btn--lever disabled:opacity-50"
                                    >
                                      Confirm Repair
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setRepairArmedId(null)}
                                      className="btn btn--ghost disabled:opacity-50"
                                    >
                                      Keep
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Repair sign-in for ${personLabel(member.account_id)}`}
                                  onClick={() => setRepairArmedId(member.account_id)}
                                  className="btn--lever disabled:opacity-50"
                                >
                                  Repair Sign-In
                                </button>
                              )
                            )}

                            {canClearLabellingPin(member) && (
                              clearPinArmedId === member.account_id ? (
                                <>
                                  <p className="max-w-[34ch]">
                                    Clears {personLabel(member.account_id)}&apos;s labelling PIN, if they have one.
                                    They set a new one themselves on Teach Shadow.
                                  </p>
                                  <div className="flex flex-wrap gap-[var(--s2)]">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleClearLabellingPin(member.account_id)}
                                      className="btn btn--danger disabled:opacity-50"
                                    >
                                      Confirm Clear
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setClearPinArmedId(null)}
                                      className="btn btn--ghost disabled:opacity-50"
                                    >
                                      Keep
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Clear labelling PIN for ${personLabel(member.account_id)}`}
                                  onClick={() => setClearPinArmedId(member.account_id)}
                                  className="btn btn--ghost disabled:opacity-50"
                                >
                                  Clear Labelling PIN
                                </button>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  </tbody>
                </table>
                </div>
                </>
              )}
              </div>
            </div>
          </section>
        )}

        {tab === 'invite-staff' && (
          <form onSubmit={inviteStaff} className="mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
            <div>
              <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Add a coach, staff member, or guardian</h2>
              <p className="t-body mt-[var(--s3)]">
                Coaches, staff, volunteers and guardians sign in with an emailed link — no Microsoft account
                needed. Guardians can also make a password after their first link. Enter the email address
                the link should reach.
              </p>
            </div>

            <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
              <p className="t-eyebrow">One step</p>
              <p className="t-body mt-[var(--s2)]">
                This form gives them their role. As soon as it is saved, they can go to the login page,
                choose Email Link, enter this address, and sign in from their inbox. No Entra ID guest
                invite is involved for any role on this form.
              </p>
            </div>

            <div className="field">
              <label htmlFor="invite-email" className="t-label">
                Email address
              </label>
              <input
                id="invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(event) => {
                  // Any edit takes a named role change back.
                  setPendingRoleChange(null);
                  setInviteEmail(event.target.value);
                }}
                placeholder="coach@example.com"
                className="input"
              />
            </div>

            <fieldset>
              <legend className="t-label">Role</legend>
              <div className="mt-[var(--s2)] space-y-[var(--s2)]">
                {STAFF_ROLES.map((option) => {
                  const blockedReason = option.value === 'parent' ? parentInviteBlockedReason : null;

                  return (
                    <label
                      key={option.value}
                      className={`flex items-start gap-[var(--s3)] rounded-[var(--r-md)] border p-[var(--s3)] transition ${
                        blockedReason
                          ? 'mat-leather cursor-not-allowed border-[color:var(--hide-700)] opacity-70'
                          : inviteRole === option.value
                            ? 'mat-leather--raised cursor-pointer border-[color:var(--brass-400)] bg-[rgb(var(--brass-400-rgb)_/_.07)]'
                            : 'mat-leather cursor-pointer border-[color:var(--hide-700)] hover:border-[color:var(--brass-700)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="invite-role"
                        value={option.value}
                        checked={inviteRole === option.value}
                        disabled={Boolean(blockedReason)}
                        onChange={() => {
                          setPendingRoleChange(null);
                          setInviteRole(option.value);
                        }}
                        className="mt-1 accent-[var(--brass-500)]"
                      />
                      <span>
                        <span className="block text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]">{option.label}</span>
                        <span className="t-muted mt-[var(--s1)] block">{option.blurb}</span>
                        {blockedReason && (
                          <span className="mt-[var(--s1)] block text-[length:var(--t-xs)] font-semibold text-[color:var(--restricted-ink)]">
                            ▲ {blockedReason}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="t-muted mt-[var(--s3)]">
                Adding another gym admin is a platform-owner action — ask PPBF to do it.
              </p>
            </fieldset>

            {/* A parent account reads the gym through this link and nothing
                else, so it is captured with the invite rather than left for a
                screen that does not exist. */}
            {inviteRole === 'parent' && !parentInviteBlockedReason && (
              <fieldset className="space-y-[var(--s4)] rounded-[var(--r-md)] border border-[color:var(--hide-600)] p-[var(--s4)]">
                <legend className="t-eyebrow px-[var(--s1)]">
                  Which child
                </legend>
                <p className="t-body">
                  A guardian sees only the athletes named here, and this is the only screen that links them. To give a
                  guardian a second child, enter the email address their login already uses and choose the other athlete.
                </p>

                <div className="field">
                  <label htmlFor="guardian-full-name" className="t-label">
                    Guardian&apos;s full name
                  </label>
                  <input
                    id="guardian-full-name"
                    type="text"
                    required
                    value={guardianFullName}
                    onChange={(event) => setGuardianFullName(event.target.value)}
                    placeholder="Dana Johnson"
                    className="input"
                  />
                </div>

                <div className="field">
                  <label htmlFor="guardian-athlete" className="t-label">
                    Athlete
                  </label>
                  <p className="t-muted mb-[var(--s2)]">
                    Check this carefully — it decides whose records this adult can open.
                  </p>
                  <select
                    id="guardian-athlete"
                    required
                    value={guardianAthleteId}
                    onChange={(event) => setGuardianAthleteId(event.target.value)}
                    className="select"
                  >
                    <option value="">Choose an athlete...</option>
                    {roster.map((athlete) => (
                      <option key={athlete.athlete_id} value={athlete.athlete_id}>
                        {athlete.full_name} ({athlete.athlete_id})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="guardian-relationship" className="t-label">
                    Relationship to the athlete
                  </label>
                  <select
                    id="guardian-relationship"
                    required
                    value={guardianRelationship}
                    onChange={(event) => setGuardianRelationship(event.target.value)}
                    className="select"
                  >
                    {GUARDIAN_RELATIONSHIPS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </fieldset>
            )}

            {inviteCannotChangeRole && inviteExistingMember && !pendingRoleChange && (
              <p className="t-body" role="status">
                {inviteExistingMember.login_email} is a {roleLabel(inviteExistingMember.role)} here. An invite
                cannot change that role.
              </p>
            )}

            {pendingRoleChange ? (
              /* The confirm is not the submit button and not in its place: the
                 sentence takes that spot, so a double-click or a second Enter
                 lands on text, not on the change. */
              <>
                <p className="t-body" role="status">
                  {pendingRoleChange.email} is a {roleLabel(pendingRoleChange.fromRole)} here. Saving this makes them
                  a {roleLabel(pendingRoleChange.role)} instead (a person holds one role here) and signs them out;
                  they sign back in as a {roleLabel(pendingRoleChange.role)}.
                  {inviteExistingMember && (!inviteExistingMember.active_flag || !inviteExistingMember.membership_active)
                    ? ' It also turns their sign-in back on.'
                    : ''}
                </p>
                <div className="flex flex-wrap gap-[var(--s2)]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitInvite(pendingRoleChange.fromRole)}
                    className="btn btn--danger whitespace-nowrap disabled:opacity-50"
                  >
                    {`Change ${pendingRoleChange.email} To ${roleLabel(pendingRoleChange.role)}`}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingRoleChange(null)}
                    className="btn btn--ghost whitespace-nowrap disabled:opacity-50"
                  >
                    Keep Their Role
                  </button>
                </div>
              </>
            ) : (
              <button
                type="submit"
                disabled={busy || !inviteReady}
                className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? 'Adding...' : 'Add To My Gym'}
              </button>
            )}
            <WaitingInvitations asked={askedCount} onTooLate={() => void load()} />
          </form>
        )}

        {tab === 'add-athlete' && (
          <form data-kept="" onSubmit={addAthlete} className="mat-leather space-y-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
            <div>
              <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Add an athlete</h2>
              <p className="t-body mt-[var(--s3)]">
                This puts the athlete in your gym and gives you a sign-in ID plus a one-time activation code
                every new athlete gets. They have to choose their own PIN the first time they sign in — you never see it.
              </p>
            </div>

            <fieldset>
              <legend className="t-label">Where is this athlete now?</legend>
              <div className="mt-[var(--s2)] space-y-[var(--s2)]">
                {ATHLETE_MODES.map((option) => (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer items-start gap-[var(--s3)] rounded-[var(--r-md)] border p-[var(--s3)] transition ${
                      athleteMode === option.value
                        ? 'mat-leather--raised border-[color:var(--brass-400)] bg-[rgb(var(--brass-400-rgb)_/_.07)]'
                        : 'mat-leather border-[color:var(--hide-700)] hover:border-[color:var(--brass-700)]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="athlete-mode"
                      value={option.value}
                      checked={athleteMode === option.value}
                      onChange={() => {
                        setAthleteMode(option.value);
                        // The two modes mean different things by "athlete id":
                        // one is being invented, the other is being chosen off
                        // a list. Carrying a value across would submit an id
                        // the admin never picked in this mode.
                        if (rosterCreatedFor) {
                          // Leaving a record that was written but never got its
                          // sign-in: this is the "start a different athlete"
                          // the locked note advertises, so drop that child's
                          // details along with the id. Clearing only the id
                          // would leave them unlocked under the next free number,
                          // one press from a second record for the same child.
                          resetAthleteForm();
                        } else {
                          setAthleteId('');
                          // Untouched again, so "new" offers the next free id
                          // rather than an empty box.
                          setAthleteIdTouched(false);
                        }
                      }}
                      className="mt-1 accent-[var(--brass-500)]"
                    />
                    <span>
                      <span className="block text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]">{option.label}</span>
                      <span className="t-muted mt-[var(--s1)] block">{option.blurb}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {athleteMode === 'new' ? (
              // Disabled as a block once the record is written: the retry
              // sends only the sign-in half, so an edit here would silently
              // change nothing, and an edited record ID would leave the
              // already-written row orphaned behind a second one.
              <fieldset
                disabled={athleteDetailsLocked}
                className="space-y-[var(--s4)] rounded-[var(--r-md)] border border-[color:var(--hide-600)] p-[var(--s4)] disabled:opacity-70"
              >
                <p className="t-eyebrow">Athlete Details</p>

                <div className="field">
                  <label htmlFor="athlete-id" className="t-label">
                    Athlete record ID
                  </label>
                  <p className="t-muted mb-[var(--s2)]">
                    Permanent id for their record in your roster — every session, goal, and review hangs off it.
                    {/* "Next free" is only said when there is a roster it was
                        worked out from; while it loads nothing is claimed. */}
                    {!athleteIdTouched && suggestedAthleteId ? (
                      ` Filled in with the next free one for your gym (${suggestedAthleteId}). Change it if your gym numbers differently.`
                    ) : !athleteIdTouched && !loading ? (
                      <>
                        {' '}
                        Your gym roster could not be read, so no ID was filled in. Reload this page to try again,
                        or type one yourself — short and unique, like <code>ath-001</code>.
                      </>
                    ) : (
                      <>
                        {' '}
                        Short and unique, like <code>ath-001</code>.
                      </>
                    )}
                  </p>
                  <input
                    id="athlete-id"
                    type="text"
                    required
                    value={effectiveAthleteId}
                    onChange={(event) => {
                      setAthleteIdTouched(true);
                      setAthleteId(event.target.value.trim());
                    }}
                    placeholder="ath-001"
                    className="input font-mono"
                  />
                  {/*
                    The duplicate that actually costs something, and the reason
                    the suggestion above could not ship alone. Two records can
                    never share an id -- the create route is create-only and the
                    primary key refuses it. What nothing prevents is the same
                    CHILD entered twice under two ids, leaving one kid with two
                    sets of sessions, goals and reviews that can never be added
                    together.

                    Auto-filling the id makes that MORE likely, because it
                    removes the moment where an admin types ath-001, finds it
                    taken, and thinks "hold on, is this the same kid?".

                    It warns and never blocks: siblings share surnames and twins
                    share birthdays, so a match on both is a question, not proof.
                  */}
                  {duplicateAthlete && (
                    <div className="alert alert--warning mt-[var(--s2)]" role="status">
                      <span className="alert-icon" aria-hidden="true">▲</span>
                      <div className="alert-body">
                        <p className="alert-msg">
                          {duplicateAthlete.full_name} is already on your roster. If that is this same athlete, switch to
                          “Already on the roster” above rather than adding a second record — otherwise their sessions,
                          goals and reviews end up split across two. If they are different people who share a name,
                          carry on.
                        </p>
                      </div>
                    </div>
                  )}
                  {collidingAthlete && (
                    <div className="alert alert--warning mt-[var(--s2)]" role="alert">
                      <span className="alert-icon" aria-hidden="true">▲</span>
                      <div className="alert-body">
                        <p className="alert-msg">
                          {collidingAthlete.full_name} already holds record ID {collidingAthlete.athlete_id}. Pick a
                          different ID — or, if that is this same athlete, switch to “Already on the roster”.
                        </p>
                      </div>
                    </div>
                  )}
                  {athleteDetailsLocked && (
                    <p className="mt-[var(--s2)] text-[length:var(--t-xs)] font-semibold text-[color:var(--cleared-ink)]">
                      ✓ Roster record saved, so these details are locked — they are not resent when you submit again.
                      Finish by giving them a sign-in ID below. To start a different athlete instead, switch modes
                      above and back.
                    </p>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="athlete-full-name" className="t-label">
                    Full name
                  </label>
                  <input
                    id="athlete-full-name"
                    type="text"
                    required
                    value={athleteFullName}
                    onChange={(event) => setAthleteFullName(event.target.value)}
                    placeholder="Alex Johnson"
                    className="input"
                  />
                </div>

                <div className="grid gap-[var(--s4)] sm:grid-cols-2">
                  <div className="field">
                    <label htmlFor="athlete-dob" className="t-label">
                      Date of birth
                    </label>
                    <input
                      id="athlete-dob"
                      type="date"
                      required
                      value={athleteDob}
                      onChange={(event) => setAthleteDob(event.target.value)}
                      className="input"
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="athlete-weight-class" className="t-label">
                      Weight class
                    </label>
                    <input
                      id="athlete-weight-class"
                      type="text"
                      required
                      value={athleteWeightClass}
                      onChange={(event) => setAthleteWeightClass(event.target.value)}
                      placeholder="middleweight"
                      className="input"
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="athlete-gym-status" className="t-label">
                    Status in the gym
                  </label>
                  <select
                    id="athlete-gym-status"
                    required
                    value={athleteGymStatus}
                    onChange={(event) => setAthleteGymStatus(event.target.value)}
                    className="select"
                  >
                    {GYM_STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  {/* CT-15: this is a free-text NOTE, not the authoritative
                      emergency contact record -- pilot.emergency_contacts
                      (structured: name, relationship, phone, email) is, and it
                      is entered separately through intake review. There is no
                      existing athlete yet at this point in the form, so there
                      is nothing structured to show here the way
                      /admin/athletes shows it for an existing one; the fix on
                      this screen is stating plainly what this field is. */}
                  <label htmlFor="athlete-emergency-contact" className="t-label">
                    Emergency contact note
                  </label>
                  <p className="t-muted mb-[var(--s2)]">
                    Who to call, and the number. Required — an athlete cannot train without one on file. This is a
                    note, not the verified contact record; add a structured emergency contact through intake review
                    when one exists.
                  </p>
                  <input
                    id="athlete-emergency-contact"
                    type="text"
                    required
                    value={athleteEmergencyContact}
                    onChange={(event) => setAthleteEmergencyContact(event.target.value)}
                    placeholder="Dana Johnson (mother) 555-0101"
                    className="input"
                  />
                </div>

                <div className="field">
                  <label htmlFor="athlete-coach" className="t-label">
                    Coach
                  </label>
                  <p className="t-muted mb-[var(--s2)]">
                    {coachOptions.length > 0
                      ? 'A coach only sees the athletes assigned to them. Every athlete record has to name one, so pick whoever will be working with them.'
                      : loading
                      ? 'Loading the staff list...'
                      : !membersAvailable
                      ? 'The staff list could not be loaded, so no coach can be offered here. Reload the page to try again.'
                      : 'No coaches in your gym yet, and an athlete record has to name one — add a coach on the “Add Coach, Staff Or Guardian” tab, then come back here.'}
                  </p>
                  <select
                    id="athlete-coach"
                    required
                    value={athleteCoachId}
                    onChange={(event) => setAthleteCoachId(event.target.value)}
                    className="select"
                  >
                    <option value="">{COACH_PLACEHOLDER}</option>
                    {coachOptions.map((coach) => (
                      <option key={coach.account_id} value={coach.account_id}>
                        {coachPickerLabels.get(coach.account_id) ?? STAFF_LIST_NAME_FLOOR}
                      </option>
                    ))}
                  </select>
                </div>
              </fieldset>
            ) : rosterAvailable ? (
              unlinkedAthletes.length === 0 ? (
                <div className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                  <p className="t-eyebrow">
                    Nobody is waiting
                  </p>
                  <p className="t-body mt-[var(--s2)]">
                    {roster.length === 0
                      ? 'There are no athlete records in your gym yet, so there is nothing to attach a login to. Choose “New to the gym” above.'
                      : 'Every athlete on your roster already has a sign-in. Choose “New to the gym” above to add someone else.'}
                  </p>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="athlete-id-picker" className="t-label">
                    Which athlete
                  </label>
                  <p className="t-muted mb-[var(--s2)]">
                    Only athletes with no sign-in yet are listed — {unlinkedAthletes.length} of {roster.length} on your
                    roster.
                  </p>
                  <select
                    id="athlete-id-picker"
                    required
                    value={athleteId}
                    onChange={(event) => setAthleteId(event.target.value)}
                    className="select"
                  >
                    <option value="">Choose an athlete...</option>
                    {unlinkedAthletes.map((athlete) => (
                      <option key={athlete.athlete_id} value={athlete.athlete_id}>
                        {athlete.full_name} ({athlete.athlete_id})
                      </option>
                    ))}
                  </select>
                </div>
              )
            ) : (
              // Fallback for when the roster directory could not be read. The
              // link still works by id, so keep the tab usable -- but say
              // plainly that this mode will not create anything, which is
              // exactly the confusion the typed-id form used to cause.
              <div className="field">
                <label htmlFor="athlete-id" className="t-label">
                  Athlete record ID
                </label>
                <p className="t-muted mb-[var(--s2)]">
                  Your roster could not be loaded, so type the id. The record must already exist — this mode only
                  attaches a login to it. If the athlete is new, choose “New to the gym” above instead.
                </p>
                <input
                  id="athlete-id"
                  type="text"
                  required
                  value={athleteId}
                  onChange={(event) => setAthleteId(event.target.value.trim())}
                  placeholder="ath-001"
                  className="input font-mono"
                />
              </div>
            )}

            <div className="field">
              <label htmlFor="athlete-account-id" className="t-label">
                Sign-in ID
              </label>
              {/* F-102 (Jason: "B: Change the guidance (Recommended)"): the
                  sign-in ID outlives the athlete's record, so it should not
                  be the child's real name. Wording PROPOSED. */}
              <p className="t-muted mb-[var(--s2)]">
                What the athlete types to sign in. Use their ring name or a number, not their real name.
                Example: <code>southpaw12</code>. Keep it simple and unique.
              </p>
              <input
                id="athlete-account-id"
                type="text"
                required
                value={athleteAccountId}
                onChange={(event) => setAthleteAccountId(event.target.value.trim())}
                placeholder="southpaw12"
                className="input font-mono"
              />
            </div>

            {/*
              A disabled button that cannot say why is a dead end, and this is
              the form a gym uses to onboard its first athlete. Rendered above
              the button so it is read before the thing that will not respond,
              and only while something is actually missing.
            */}
            {!busy && missingAthleteFields.length > 0 && (
              <div aria-live="polite" className="alert alert--warning">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-msg">Still needed before this can be saved: {missingAthleteFields.join(', ')}.</p>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !canSubmitAthlete}
              className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy
                ? 'Creating...'
                : athleteMode === 'new'
                  ? 'Add Athlete & Get Code'
                  : 'Create Sign-In & Get Code'}
            </button>
          </form>
        )}
      </>
  );

  if (desk) {
    return (
      <FrontDeskRoom
        intro={intro}
        links={deskLinks}
        today={<><GymOfficeSafetyStrip /><OnTheFloorStaffLine /></>}
        officePages={officePages}
      >
        {work}
      </FrontDeskRoom>
    );
  }

  return (
    /* ge-frontoffice: Golden Era Visual 007 scope. This class is the ONLY
       change on this route -- the plank wall, the nameplate tab plaques, the
       screwed register frame and the ruled paper all live in scoped CSS under
       .ge-frontoffice in design-system/current/ppbf-golden-era.css, so every
       control, gate and role check on this console is untouched. It sits on
       the authorised console only: WrongRoleNotice and the loading state stay
       outside the scope on purpose. */
    <main className="ge-frontoffice room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div className="mx-auto w-full max-w-5xl space-y-[var(--s5)]">
        <header className="relative mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
          {/* The desk lamp over the roster. .lamp draws the shade and the pool
              of light under it, and had no app usage at all. */}
          <span className="lamp" aria-hidden="true" style={{ left: '50%', translate: '-50% 0' }} />
          <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
            <div>
              <p className="t-eyebrow">People</p>
              <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Gym Office</h1>
              <p className="t-body mt-[var(--s3)]">
                {intro}
              </p>
            </div>
            <div className="flex flex-wrap gap-[var(--s3)]">
              {deskLinks}
            </div>
          </div>
          {officePages}
        </header>

        {/* The admin's morning safety check, from home (lane U2, audit UX-A A-2). */}
        <GymOfficeSafetyStrip />

        {/* Who is on the floor now (lane W4-3, FN-3; Jason Q3.3 A): names only, read once on open. */}
        <OnTheFloorStaffLine />

        {work}
      </div>
    </main>
  );
}

function PeopleConsoleRoleSwitch() {
  const session = usePilotSession();

  if (session.loading) {
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <p className="t-body">Loading...</p>
      </main>
    );
  }

  // RoleSessionGate already proved the caller is some flavour of admin; this
  // narrows further, because 'admin' there also covers platform owners.
  if (!isOrganizationAdminSessionRole(session.role)) {
    return <WrongRoleNotice />;
  }

  // Name edits go through a Microsoft-only write (PATCH /api/pilot/admin/staff);
  // a local PIN session can read this list but not save a name.
  return (
    <PeopleConsoleContent
      microsoftSession={session.authProvider === 'microsoft'}
      ownAccountId={session.accountId ?? null}
    />
  );
}

export default function PeopleConsolePage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <PeopleConsoleRoleSwitch />
    </RoleSessionGate>
  );
}
