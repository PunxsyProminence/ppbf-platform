'use client';

import { type ReactNode, useEffect, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';

import { apiBase } from '@/lib/apiBase';
import { useRoomLook } from '@/components/look/roomLook';
import { useDialogFocusTrap } from '@/src/lib/useDialogFocusTrap';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { getPilotRoleDestination } from '@/src/shared/pilotRoleRouting';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { requiredCredentialFor } from '@/src/server/pilot/credentialPolicy';

import s from './Exchange.module.css';

type FeedbackKind = 'success' | 'error' | 'info';

interface OrganizationSummary {
  organization_id: string;
  organization_name: string;
  status: string;
}

interface CountMetric {
  status: 'available' | 'unavailable' | 'insufficient_data';
  count: number | null;
}

interface BoardSummary {
  activeAthletes: CountMetric;
  trainingSessions30Days: CountMetric & { completedCount: number | null; completionRate: number | null };
  goalStatusBuckets: { active: CountMetric; completed: CountMetric; other: CountMetric };
  coachReviews30Days: CountMetric & { approvedCount: number | null; approvalRate: number | null };
}

interface GymSummary {
  organization_id: string;
  board: BoardSummary;
  /** SHADOW use in 30 days, floored (lane W5-BUG, B4): a count from 5 up, otherwise suppressed. */
  shadow_uses?: unknown;
  capabilityAccess: Record<string, boolean>;
  trackAssignments: Record<string, string[]>;
  /** How many are here now, floored (lane W4-3, FN-4c): a count from 5 up, otherwise suppressed. */
  on_the_floor?: unknown;
}

const INVITABLE_ROLES = [
  { value: 'organization_admin', label: 'Organization Admin' },
  { value: 'coach', label: 'Coach' },
  { value: 'staff', label: 'Staff' },
  { value: 'volunteer', label: 'Volunteer' },
  { value: 'board', label: 'Board' },
];

// What the outgoing admin becomes: the three staff roles the transfer route
// accepts (lane L31). 'Admin' left two admins; 'Athlete' and 'Parent' made
// accounts with no roster record or child to sign in to.
const DEMOTE_ROLES = [
  { value: 'coach', label: 'Coach' },
  { value: 'staff', label: 'Staff' },
  { value: 'volunteer', label: 'Volunteer' },
];

// The roles the memberships route accepts (MANAGEABLE_ROLES in
// app/api/pilot/platform/organizations/memberships/route.ts) less its legacy
// 'admin' alias (lane OFF, OVERWATCH GO Q3 A on #2395). No Parent: the route
// refuses it (OVERWATCH, #3012), which leaves the invite list's own roles.
const MEMBERSHIP_ROLES = INVITABLE_ROLES;

type ArmedAction =
  | 'invite' | 'promote' | 'transfer' | 'disable' | 'restore' | 'grant' | 'revoke'
  | 'memberOn' | 'memberOff' | 'unbind';

/** The sheet each write is on: in the new look what came of a press is said on the sheet it was pressed on. */
type Sheet = 'invite' | 'admin' | 'standing' | 'account' | 'member' | 'shadow' | 'unbind';
const SHEET_OF: Record<ArmedAction, Sheet> = {
  invite: 'invite', promote: 'admin', transfer: 'admin', disable: 'account', restore: 'account',
  memberOn: 'member', memberOff: 'member', grant: 'shadow', revoke: 'shadow', unbind: 'unbind',
};

const ORG_STATUSES = ['active', 'inactive', 'suspended', 'pending'] as const;
type OrgStatus = (typeof ORG_STATUSES)[number];

// Closing a gym IS `inactive`. The owner's word for the job is "close a gym";
// `inactive` is what the column stores and what the audit event records. The
// two are named together everywhere below rather than one replacing the other,
// the same way #514 kept machine identifiers in a "filed as" line instead of
// deleting them out of the prose.
const CLOSED_STATUS: Exclude<OrgStatus, 'active'> = 'inactive';

// Law 3: colour is never the only channel. Every standing carries a glyph and
// an uppercase label as well as its rung, and the badge class only ever says
// the same thing the label already said.
//
// Rungs: `active` is the cleared rung. `suspended` is --restricted because a
// hold is an action state -- somebody has to end it. `inactive` and `pending`
// are --filed, which ppbf.css reserves for exactly this ("lifecycle/account
// states -- Deactivated, Unfilled, Archived, Unknown -- never for anything
// Layer 11 or a queue outcome actually gates on"). A closed gym is a
// lifecycle state, not a safety state; putting the --locked medical stop on
// it is what makes that signal stop meaning anything.
const GYM_STANDING: Record<string, { badgeClass: string; glyph: string; label: string; meaning: string }> = {
  active: {
    badgeClass: 'badge badge--cleared',
    glyph: '\u2713',
    label: 'open',
    meaning: 'Open. Everyone signs in and works as normal.',
  },
  inactive: {
    badgeClass: 'badge badge--filed',
    glyph: '\u25A0',
    label: 'closed',
    meaning:
      'Closed. Nobody but a platform owner can sign in to it. Every record it holds is still on file.',
  },
  suspended: {
    badgeClass: 'badge badge--restricted',
    glyph: '\u25B2',
    label: 'on hold',
    meaning: 'On hold. Nobody but a platform owner can sign in to it while the hold is on.',
  },
  pending: {
    badgeClass: 'badge badge--filed',
    glyph: '\u25CB',
    label: 'not open yet',
    meaning: 'Not open yet. Nobody but a platform owner can sign in until somebody opens it.',
  },
};

const UNKNOWN_STANDING = {
  badgeClass: 'badge badge--filed',
  glyph: '?',
  label: 'unknown',
  meaning: 'This desk could not read its standing. Refresh the page before you act on it.',
};

// What the confirmation slip says for each of the three standings that sign
// everybody out. `active` is not here on purpose: opening a gym is the way
// back, it revokes nothing, and putting a confirmation in front of the way
// back is how somebody stays locked out.
const STANDING_CHANGE: Record<
  Exclude<OrgStatus, 'active'>,
  { trigger: string; title: (gym: string) => string; body: string; confirmLabel: string; done: (gym: string) => string }
> = {
  inactive: {
    trigger: 'Close This Gym',
    title: (gym) => `Close ${gym}?`,
    body:
      'This closes the gym the moment you confirm. It is not a delete \u2014 every record it holds stays'
      + ' on file \u2014 and you can open it again whenever you want it back.',
    confirmLabel: 'YES, CLOSE THIS GYM',
    done: (gym) =>
      `${gym} is closed. Everyone scoped to it was signed out. Nothing was deleted \u2014 set it open again`
      + ' whenever you want it back.',
  },
  suspended: {
    trigger: 'Put This Gym On Hold',
    title: (gym) => `Put ${gym} on hold?`,
    body:
      'This puts the hold on the moment you confirm. It is not a delete \u2014 every record it holds stays'
      + ' on file \u2014 and you can open it again whenever the hold is done.',
    confirmLabel: 'YES, PUT IT ON HOLD',
    done: (gym) => `${gym} is on hold. Everyone scoped to it was signed out. Nothing was deleted.`,
  },
  pending: {
    trigger: 'Mark Not Open Yet',
    title: (gym) => `Mark ${gym} not open yet?`,
    body:
      'This sends the gym back to not-open-yet the moment you confirm. It is not a delete \u2014 every record'
      + ' it holds stays on file \u2014 and you can open it again when its onboarding is finished.',
    confirmLabel: 'YES, MARK IT NOT OPEN YET',
    done: (gym) => `${gym} is marked not open yet. Everyone scoped to it was signed out. Nothing was deleted.`,
  },
};

async function postJson(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(`${apiBase()}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
  if (!response.ok) {
    throw new Error(payload.error || `Request failed: ${path}`);
  }
  // 202 is asked, not added, even when the rest of the answer was lost.
  return response.status === 202 ? { ...payload, invited: true } : payload;
}

/** They belong to another gym: asked, not added (OD-2026-12-31-002). */
function askedWords(who: string, role: string, gym: string, answer: Record<string, unknown>): string {
  const label = INVITABLE_ROLES.find((option) => option.value === role)?.label ?? role;
  return `${who} belongs to another gym, so they have been asked to join ${gym} as ${label}. They are not in it until they accept, and nothing was sent: tell them to sign in and press their own gym's name at the top of the page.`
    + (answer.login_off === true ? ' Their login is switched off, so they cannot answer until you switch it on.' : '')
    + ` To take the question back, use Gym Membership, Membership Off${typeof answer.account_id === 'string' ? `, with the account ID ${answer.account_id}` : ''}.`;
}

function metricLabel(metric: CountMetric): string {
  if (metric.status === 'available') {
    return String(metric.count);
  }
  if (metric.status === 'insufficient_data') {
    return 'Suppressed';
  }
  return 'No data yet';
}

// The on-the-floor tile (lane W4-3, FN-4c) and the SHADOW Uses tile (lane W5-BUG, B4). The route
// floors each count; this reads only a count from 5 up or "Suppressed" (FN-0 flag 3), and anything
// else -- a missing field, a malformed one, or a count under the floor -- as "Could not be checked",
// never as a number or a zero.
function flooredLabel(value: unknown): string {
  if (!value || typeof value !== 'object') return 'Could not be checked';
  const metric = value as Record<string, unknown>;
  if (metric.status === 'insufficient_data' && metric.count === null) return 'Suppressed';
  if (metric.status === 'available' && Number.isInteger(metric.count) && (metric.count as number) >= 5) {
    return String(metric.count);
  }
  return 'Could not be checked';
}

/** What is said under a press is brought into sight, once, as it is said. */
const intoSight = (said: HTMLElement | null) => said?.scrollIntoView?.({ block: 'nearest' });

/** Two gyms can carry one name, and on this desk the name says which gym a press is for: then each is said with its ID. */
function gymNamed(organizations: OrganizationSummary[], id: string): string {
  const nameOf = (org: OrganizationSummary) => org.organization_name || org.organization_id;
  const read = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  const gym = organizations.find((org) => org.organization_id === id);
  if (!gym) return id;
  const twin = organizations.some((org) => org !== gym && read(nameOf(org)) === read(nameOf(gym)));
  return twin ? `${nameOf(gym)} (${id})` : nameOf(gym);
}

/** The sheets, beside the switchboard. */
function Lines({ desk, children }: { desk: boolean; children: ReactNode }) {
  return desk ? <div className={s.lines}>{children}</div> : <>{children}</>;
}

export default function PlatformConsole() {
  const desk = useRoomLook('platformDesk') === 'new';
  const room = useRef<HTMLDivElement | null>(null);
  const session = usePilotSession();
  const isMicrosoftSession = session.authProvider === 'microsoft';
  const sessionRole = session.role;
  const authChecked = !session.loading;
  const hasPlatformAccess = isMicrosoftSession && sessionRole === 'platform_owner';
  // The app's bar stays at the top of the window, one row high or three, and each sheet's plate stops under it.
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!desk || !hasPlatformAccess || !bar) return undefined;
    const measure = () => room.current?.style.setProperty('--bar', `${bar.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, [desk, hasPlatformAccess]);

  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [summary, setSummary] = useState<GymSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: FeedbackKind; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [pressedOn, setPressedOn] = useState<{ sheet: Sheet; gym: string } | null>(null);

  // The standing this desk has been ASKED for and has not been given yet.
  // Nothing is posted while this is set -- it is the whole reason the
  // confirmation exists, so `changeOrganizationStatus` is unreachable for
  // these three standings except through `confirmStandingChange` below.
  const [pendingStanding, setPendingStanding] = useState<Exclude<OrgStatus, 'active'> | null>(null);
  // closeOnEscape: false, for the same reason /admin's bulk-delete confirm
  // sets it: this slip's own copy says the two buttons are the two ways out,
  // and an incidental Escape must not become an undocumented third.
  const standingConfirmRef = useDialogFocusTrap<HTMLElement>({
    open: pendingStanding !== null,
    onClose: () => setPendingStanding(null),
    closeOnEscape: false,
  });

  // A question asked while another is still open takes its place without opening anything, so the trap above does not
  // move. The new look goes to it, as it does to the first one: it may be out of sight below the press.
  useEffect(() => {
    if (desk && pendingStanding) standingConfirmRef.current?.querySelector('button')?.focus();
  }, [desk, pendingStanding, standingConfirmRef]);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState(INVITABLE_ROLES[0].value);

  // Promote an existing account, already a member of the selected gym, to
  // organization_admin -- POST /api/pilot/platform/organizations/assign-admin.
  const [promoteAccountId, setPromoteAccountId] = useState('');

  // Swap the gym's admin seat -- POST /api/pilot/platform/organizations/transfer-admin.
  // The outgoing admin does not go anywhere without a landing role, so the
  // form requires one; the six values are exactly what the API accepts.
  const [transferFromAccountId, setTransferFromAccountId] = useState('');
  const [transferToAccountId, setTransferToAccountId] = useState('');
  const [transferDemoteRole, setTransferDemoteRole] = useState(DEMOTE_ROLES[0].value);

  // Suspend or restore any staff account in the selected gym --
  // POST /api/pilot/platform/users/status -- or switch a parent account off.
  // The API itself refuses an athlete target and switching a parent back on
  // (those belong to the gym's own admin), so this form
  // does not need to pre-filter by role -- the refusal reason comes back
  // from the server and is shown as-is.
  const [statusAccountId, setStatusAccountId] = useState('');

  // Grants/revokes has_master_shadow_access -- a standing, platform-wide
  // (not gym-scoped) privilege flag -- POST /api/pilot/platform/users/master-shadow-access.
  const [shadowAccountId, setShadowAccountId] = useState('');

  // One account's role and membership in the selected gym --
  // POST /api/pilot/platform/organizations/memberships (lane OFF, OFF-2).
  const [membershipAccountId, setMembershipAccountId] = useState('');
  // Starts on Coach, not the gym's top role: a press that skips the drop-down
  // does not hand out the admin role.
  const [membershipRole, setMembershipRole] = useState('coach');

  // Any account's Microsoft link, in any gym --
  // POST /api/pilot/platform/users/microsoft-unbind (lane OFF, OFF-2).
  const [unbindAccountId, setUnbindAccountId] = useState('');

  // The account write whose button was pressed once (F-084). The first press
  // only arms it, and the button then says what the second press does and to
  // which gym -- the Cancel Class pattern (app/schedule/page.tsx). The gym is
  // otherwise named only in the picker at the top of the page. `target` is
  // what the write would send when it was armed: change the gym or any field
  // and the button is no longer armed, so the next press only arms it again.
  const [armed, setArmed] = useState<{ action: ArmedAction; target: string } | null>(null);

  // A Gym Membership or Reset Microsoft Sign-In field drops its own section's
  // armed write as soon as it changes, so going away and back never re-arms it
  // without a press. A write armed in another section is left as it was.
  function disarmIf(...actions: ArmedAction[]) {
    setArmed((current) => (current && actions.includes(current.action) ? null : current));
  }

  useEffect(() => {
    if (!hasPlatformAccess) {
      return;
    }
    void (async () => {
      const response = await fetch(`${apiBase()}/api/pilot/platform/organizations`, { credentials: 'include' });
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as { organizations?: OrganizationSummary[] };
      setOrganizations(data.organizations ?? []);
    })();
  }, [hasPlatformAccess]);

  useEffect(() => {
    if (!selectedOrgId) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadingSummary(true);
    // The last read leaves the screen when a new one starts, so a read still running, or one that
    // fails, never leaves an earlier "on the floor now" number standing as current (lane W4-3, FN-4c).
    setSummary(null);
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/platform/gym-summary?organization_id=${encodeURIComponent(selectedOrgId)}`,
          { credentials: 'include', signal: controller.signal },
        );
        if (response.ok) {
          const read = (await response.json()) as GymSummary;
          // A read cancelled by a newer one never lands over it.
          if (!controller.signal.aborted) setSummary(read);
        } else {
          setSummary(null);
        }
      } catch {
        // Ignore -- an abort from switching gyms quickly is expected.
      } finally {
        if (!controller.signal.aborted) {
          setLoadingSummary(false);
        }
      }
    })();
    return () => controller.abort();
  }, [selectedOrgId]);

  const selectedOrg = organizations.find((org) => org.organization_id === selectedOrgId);
  // The gym's NAME wherever there is one. Every sentence about closing a gym
  // is read by somebody deciding whether to close that gym, and "Punxsy
  // Prominence" is what they know it as; the id is what the code knows it as.
  const selectedGymName = desk ? gymNamed(organizations, selectedOrgId) : selectedOrg?.organization_name || selectedOrgId;
  const selectedStanding = selectedOrg ? GYM_STANDING[selectedOrg.status] ?? UNKNOWN_STANDING : null;

  // A success leaves by itself. In the new look it takes only itself away, never the message that came after it.
  const leaves = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // `stays`: something he still has to do is in it, so it is not taken away after a few seconds.
  function showFeedback(kind: FeedbackKind, text: string, stays = false) {
    if (desk || stays) clearTimeout(leaves.current);
    setFeedback({ kind, text });
    if (kind === 'success' && !stays) {
      leaves.current = setTimeout(() => setFeedback(null), 5000);
    }
  }

  async function inviteStaff() {
    const email = inviteEmail.trim();
    setIsBusy(true);
    try {
      const result = await postJson('/api/pilot/platform/staff', {
        organization_id: selectedOrgId,
        login_email: email,
        role: inviteRole,
      });
      if (result.invited === true) {
        showFeedback('success', askedWords(email, inviteRole, selectedGymName, result), true);
        setInviteEmail('');
        return;
      }
      // How they sign in comes from the credential policy, as on the People
      // page: coach, staff and volunteer use an emailed link; an admin or a
      // board member needs a PPBF Microsoft identity.
      const signIn = requiredCredentialFor({ role: inviteRole as PilotRole }) === 'magic_link'
        ? `They sign in with an email link: on the login page they enter ${email}. No Microsoft account is needed.`
        : 'They sign in with Microsoft once they are in the PPBF Microsoft tenant; if they are outside it, add them as an Entra guest.';
      showFeedback('success', `${email} is now ${inviteRole.replace('_', ' ')} in this gym. Nothing was emailed; tell them. ${
        result.login_off === true ? 'Their login is switched off, so they cannot sign in until you restore it from their own gym\'s page.' : signIn}`);
      setInviteEmail('');
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to invite');
    } finally {
      setIsBusy(false);
    }
  }

  async function promoteToOrganizationAdmin() {
    const accountId = promoteAccountId.trim();
    setIsBusy(true);
    try {
      await postJson('/api/pilot/platform/organizations/assign-admin', {
        account_id: accountId,
        organization_id: selectedOrgId,
      });
      showFeedback('success', `${accountId} is now the organization admin. Their sessions were revoked, so they will need to sign in again.`);
      setPromoteAccountId('');
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to promote that account');
    } finally {
      setIsBusy(false);
    }
  }

  async function transferOrganizationAdminSeat() {
    const fromAccountId = transferFromAccountId.trim();
    const toAccountId = transferToAccountId.trim();
    setIsBusy(true);
    try {
      await postJson('/api/pilot/platform/organizations/transfer-admin', {
        organization_id: selectedOrgId,
        from_account_id: fromAccountId,
        to_account_id: toAccountId,
        demote_role: transferDemoteRole,
      });
      showFeedback(
        'success',
        `${toAccountId} is now the organization admin. ${fromAccountId} was moved to ${transferDemoteRole}. Both accounts' sessions were revoked.`,
      );
      setTransferFromAccountId('');
      setTransferToAccountId('');
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to transfer the admin seat');
    } finally {
      setIsBusy(false);
    }
  }

  // The one write. Unchanged machinery: the same POST to the same
  // platform_owner-only route, which does the same session revocation and
  // writes the same audit event. Everything this ticket added is the wording
  // and the confirmation in front of it.
  async function changeOrganizationStatus(status: OrgStatus) {
    // A half-pressed account write does not survive another action.
    setArmed(null);
    setPressedOn({ sheet: 'standing', gym: selectedOrgId });
    if (!selectedOrgId) {
      showFeedback('error', 'Choose a gym first');
      return;
    }

    setIsBusy(true);
    try {
      await postJson('/api/pilot/platform/organizations/status', {
        organization_id: selectedOrgId,
        status,
      });
      showFeedback(
        'success',
        status === 'active'
          ? `${selectedGymName} is open again. Everyone signs in as normal.`
          : STANDING_CHANGE[status].done(selectedGymName),
      );
      setOrganizations((current) =>
        current.map((org) => (org.organization_id === selectedOrgId ? { ...org, status } : org)),
      );
      setPendingStanding(null);
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to change gym status');
    } finally {
      setIsBusy(false);
    }
  }

  function askForStanding(status: Exclude<OrgStatus, 'active'>) {
    setArmed(null);
    // What came of the last question is not left standing under this one.
    if (desk) setFeedback(null);
    setPendingStanding(status);
  }

  // The only path from the three sign-everybody-out standings to the POST.
  async function confirmStandingChange() {
    if (!pendingStanding) {
      return;
    }
    await changeOrganizationStatus(pendingStanding);
  }

  async function changeAccountStatus(activeFlag: boolean) {
    const accountId = statusAccountId.trim();
    setIsBusy(true);
    try {
      await postJson('/api/pilot/platform/users/status', {
        organization_id: selectedOrgId,
        account_id: accountId,
        active_flag: activeFlag,
      });
      showFeedback(
        'success',
        activeFlag ? `${accountId} is active again.` : `${accountId} is disabled in every gym they are in. Their sessions were revoked.`,
      );
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to change that account’s status');
    } finally {
      setIsBusy(false);
    }
  }

  async function changeMasterShadowAccess(granted: boolean) {
    const accountId = shadowAccountId.trim();
    setIsBusy(true);
    try {
      await postJson('/api/pilot/platform/users/master-shadow-access', {
        account_id: accountId,
        granted,
      });
      showFeedback(
        'success',
        granted
          ? `${accountId} now holds master SHADOW access across every organization.`
          : `${accountId}’s master SHADOW access was revoked.`,
      );
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to change master SHADOW access');
    } finally {
      setIsBusy(false);
    }
  }

  // upsertOrganizationMembership sets the account's own role, gym and on/off
  // to the same and revokes every session (src/server/pilot/auth.ts); every
  // sign-in refuses an account that is off. Unless another gym has the person:
  // then it changes this gym's side alone, and the answer says so.
  async function changeMembership(activeFlag: boolean) {
    const accountId = membershipAccountId.trim();
    const roleLabel = MEMBERSHIP_ROLES.find((role) => role.value === membershipRole)?.label ?? membershipRole;
    const gym = selectedGymName;
    setIsBusy(true);
    try {
      const result = await postJson('/api/pilot/platform/organizations/memberships', {
        organization_id: selectedOrgId,
        account_id: accountId,
        role: membershipRole,
        active_flag: activeFlag,
      });
      if (result.invited === true) {
        showFeedback('success', askedWords(accountId, membershipRole, gym, result), true);
        return;
      }
      if (result.question_taken_back === true) {
        showFeedback('success', `The question to ${accountId} is taken back. They are not in ${gym}.`);
        return;
      }
      if (result.this_gym_only === true) {
        const loginOff = result.login_off === true ? ' Their login is switched off, so they cannot sign in to either until you restore it.' : '';
        showFeedback(
          'success',
          activeFlag
            ? `${accountId} is ${roleLabel} in ${gym}, membership on. They were signed out of it. Their other gym is unchanged.${loginOff}`
            : `${accountId} is off in ${gym} and was signed out of it. Their other gym is unchanged.${loginOff}`,
        );
        return;
      }
      showFeedback(
        'success',
        activeFlag
          ? `${accountId} is ${roleLabel} in ${gym}, membership on. They were signed out on every device.`
          : `${accountId} is off in ${gym}. They were signed out on every device and`
            + ' cannot sign in until it is switched back on.',
      );
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to change that membership');
    } finally {
      setIsBusy(false);
    }
  }

  // The route answers `cleared`: true when a link was cleared (and every
  // session revoked), false when none was linked and nothing was written
  // (src/server/pilot/microsoftIdentityUnbind.ts).
  async function resetMicrosoftSignIn() {
    const accountId = unbindAccountId.trim();
    setIsBusy(true);
    try {
      const result = await postJson('/api/pilot/platform/users/microsoft-unbind', { account_id: accountId });
      showFeedback(
        'success',
        result.cleared === true
          ? `${accountId}’s Microsoft sign-in is reset. They are signed out on every device, and nothing is`
            + ' linked until they next sign in with Microsoft.'
          : result.cleared === false
            ? `${accountId} had no Microsoft account linked, so nothing changed.`
            : `The reset for ${accountId} was accepted, but the answer did not say whether a Microsoft account`
              + ' was linked.',
      );
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : 'Failed to reset that Microsoft sign-in');
    } finally {
      setIsBusy(false);
    }
  }

  // What stops a write before it is armed, so an armed button never names a
  // blank account. Master SHADOW access and the Microsoft reset are the
  // writes with no gym.
  function problemWith(action: ArmedAction): string | null {
    if (action === 'grant' || action === 'revoke') {
      return shadowAccountId.trim() ? null : 'Enter the account ID';
    }
    if (action === 'unbind') {
      return unbindAccountId.trim() ? null : 'Enter the account ID';
    }
    if (!selectedOrgId) {
      return 'Choose a gym first';
    }
    switch (action) {
      case 'invite':
        return inviteEmail.trim() ? null : 'Enter an email address';
      case 'promote':
        return promoteAccountId.trim() ? null : 'Enter the account ID to promote';
      case 'transfer':
        return transferFromAccountId.trim() && transferToAccountId.trim()
          ? null
          : 'Enter both the current admin and the incoming admin';
      case 'memberOn':
      case 'memberOff':
        return membershipAccountId.trim() ? null : 'Enter the account ID';
      default:
        return statusAccountId.trim() ? null : 'Enter the account ID';
    }
  }

  // Read from the same state the write reads, at render, so what the armed
  // button names is what the second press sends.
  function armedLabel(action: ArmedAction): string {
    const gym = selectedGymName;
    switch (action) {
      case 'invite':
        return `Press again: add ${inviteEmail.trim()} as ${inviteRole.replace('_', ' ')} to ${gym}`;
      case 'promote':
        return `Press again: make ${promoteAccountId.trim()} admin of ${gym}`;
      case 'transfer':
        return `Press again: hand ${gym}’s admin seat from ${transferFromAccountId.trim()} to`
          + ` ${transferToAccountId.trim()}; ${transferFromAccountId.trim()} becomes`
          + ` ${DEMOTE_ROLES.find((role) => role.value === transferDemoteRole)?.label ?? transferDemoteRole}`;
      case 'disable':
        return `Press again: disable ${statusAccountId.trim()} in ${gym} and any other gym they are in`;
      case 'restore':
        return `Press again: restore ${statusAccountId.trim()} in ${gym}`;
      case 'grant':
        return `Press again: grant ${shadowAccountId.trim()} SHADOW access in every gym`;
      case 'revoke':
        return `Press again: revoke ${shadowAccountId.trim()}’s SHADOW access in every gym`;
      case 'memberOn':
      case 'memberOff': {
        const roleLabel = MEMBERSHIP_ROLES.find((role) => role.value === membershipRole)?.label ?? membershipRole;
        const set = `Press again: set ${membershipAccountId.trim()} as ${roleLabel} in ${gym}`;
        return action === 'memberOn'
          ? `${set}, membership on, and sign them out`
          : `Press again: switch ${membershipAccountId.trim()} off in ${gym}, and sign them out; if no other gym has`
            + ' them, they cannot sign in until it is switched back on';
      }
      case 'unbind':
        return `Press again: if ${unbindAccountId.trim()} has a Microsoft account linked, unlink it and sign`
          + ' them out on every device';
    }
  }

  // Everything the write sends, as it stands now.
  function targetOf(action: ArmedAction): string {
    switch (action) {
      case 'invite':
        return JSON.stringify([selectedOrgId, inviteEmail.trim(), inviteRole]);
      case 'promote':
        return JSON.stringify([selectedOrgId, promoteAccountId.trim()]);
      case 'transfer':
        return JSON.stringify([selectedOrgId, transferFromAccountId.trim(), transferToAccountId.trim(), transferDemoteRole]);
      case 'disable':
      case 'restore':
        return JSON.stringify([selectedOrgId, statusAccountId.trim()]);
      case 'grant':
      case 'revoke':
        return JSON.stringify([shadowAccountId.trim()]);
      case 'memberOn':
      case 'memberOff':
        return JSON.stringify([selectedOrgId, membershipAccountId.trim(), membershipRole]);
      case 'unbind':
        return JSON.stringify([unbindAccountId.trim()]);
    }
  }

  function isArmed(action: ArmedAction): boolean {
    return armed?.action === action && armed.target === targetOf(action);
  }

  function buttonLabel(action: ArmedAction, idle: string): string {
    if (isBusy) {
      return 'Working...';
    }
    return isArmed(action) ? armedLabel(action) : idle;
  }

  // First press arms; the second press of the same button writes. Pressing a
  // different button re-arms that one instead. The second click of a
  // double-click is part of the first press, not the second one.
  function pressToWrite(event: MouseEvent<HTMLButtonElement>, action: ArmedAction, write: () => Promise<void>) {
    const problem = problemWith(action);
    setPressedOn({ sheet: SHEET_OF[action], gym: selectedOrgId });
    if (problem) {
      setArmed(null);
      showFeedback('error', problem);
      return;
    }
    if (!isArmed(action)) {
      setPendingStanding(null);
      setFeedback(null);
      setArmed({ action, target: targetOf(action) });
      return;
    }
    if (event.detail > 1) {
      return;
    }
    setArmed(null);
    void write();
  }

  // What came of a press on one gym's sheet is never left under another gym's name: pick another gym and it goes to
  // the head of the page, under the name of the gym it was pressed for. The two sheets for every gym carry no name, so
  // what came of a press there stays there.
  const movedOn = pressedOn !== null && pressedOn.sheet !== 'shadow' && pressedOn.sheet !== 'unbind' && pressedOn.gym !== selectedOrgId;
  const said = feedback && (
    <div
      ref={desk ? intoSight : undefined}
      role={feedback.kind === 'error' ? 'alert' : 'status'}
      className={`alert ${
        feedback.kind === 'error'
          ? 'alert--warning'
          : feedback.kind === 'success'
            ? 'alert--success'
            : 'alert--info'
      }${desk ? ` ${s.said}` : ''}`}
    >
      <span className="alert-icon">
        {feedback.kind === 'error' ? '▲' : feedback.kind === 'success' ? '✓' : '◉'}
      </span>
      <span className="alert-msg font-semibold">
        {desk && movedOn && <strong className={s.about}>{gymNamed(organizations, pressedOn.gym)}</strong>}
        {feedback.text}
      </span>
    </div>
  );
  const saidOn = (where: Sheet) => (desk && !movedOn && pressedOn?.sheet === where ? said : null);

  // Each sheet is under the plate of the line it acts on: the picked gym's name, or no name where it is every gym.
  const onTheLine = { className: s.line, 'data-paper': true, 'data-gym': selectedGymName || undefined };
  const everyLine = { className: `${s.line} ${s.trunk}`, 'data-paper': true };
  const sheet = (fresh: { className: string }) => (
    desk ? fresh : { className: 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]' }
  );
  // A figure in its window: a number, or the word that stands where there is no number to read.
  const figure = desk ? s.drop : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)]';
  const figureSays = (says: string) => (
    desk ? (/^\d/.test(says) ? s.number : s.word) : 'mt-[var(--s2)] text-[length:var(--t-lg)] font-black text-[color:var(--bone-100)]'
  );

  if (!authChecked) {
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center px-[var(--s5)]">
        <div className="text-center">
          <p className="t-eyebrow">Checking Access</p>
          <h1 className="t-command mt-[var(--s4)]" style={{ fontSize: 'var(--t-lg)' }}>Loading...</h1>
        </div>
      </main>
    );
  }

  if (!hasPlatformAccess) {
    // The way back from this refusal is the visitor's own home, the same one
    // sign-in gives (lane U2): the Gym Office for a gym admin, their workspace
    // for any other signed-in role. A signed-out visitor, or a platform owner
    // not signed in with Microsoft (whose home is this page), has no home to
    // go to here; Sign In is their way forward.
    const homeHref = sessionRole === 'platform_owner' ? null : getPilotRoleDestination(sessionRole);
    const wayBack = isOrganizationAdminSessionRole(sessionRole)
      ? { href: '/admin/people', label: 'Back to Gym Office' }
      : homeHref
        ? { href: homeHref, label: 'Go To My Workspace' }
        : null;
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center px-[var(--s5)]">
        <div className="mat-leather mx-auto max-w-2xl space-y-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s6)] text-center">
          <p className="t-eyebrow">Access Denied</p>
          <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>Platform Owner Access Required</h1>
          <p className="t-body">
            This desk is for PPBF platform administrators only.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-[var(--s4)]">
            <Link href="/login" className="btn">
              Sign In With Microsoft
            </Link>
            {wayBack && (
              <Link href={wayBack.href} className="btn btn--ghost">
                {wayBack.label}
              </Link>
            )}
          </div>
        </div>
      </main>
    );
  }

  return (
    // A held Enter key repeats the button's click: the first arms a write and
    // the repeat would send it before the armed label could be read.
    <main
      className="room room--office min-h-screen"
      onKeyDownCapture={(event) => {
        if (event.repeat && event.key === 'Enter' && event.target instanceof HTMLButtonElement) {
          event.preventDefault();
        }
      }}
    >
      <div ref={room} className={desk ? s.room : 'mx-auto w-full max-w-3xl space-y-[var(--s6)] px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
        <header data-kept="" className={desk ? s.top : 'mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
          <p className="t-eyebrow">Platform Desk</p>
          <h1 className="t-command" style={desk ? undefined : { fontSize: 'var(--t-xl)' }}>Omega</h1>
          <p className="t-body">
            View any gym individually here, or see every gym at once in the overview. Reaches across
            organizations for operational data only -- never medical/PHI records, which stay each gym&apos;s own.
          </p>
          <div className="flex flex-wrap gap-[var(--s4)] pt-[var(--s3)]">
            <Link href="/admin/platform/overview" className="btn btn--ghost">
              All Gyms Overview
            </Link>
            <Link href="/admin/system" className="btn btn--ghost">
              System
            </Link>
            <Link href="/admin/organizations" className="btn btn--ghost">
              Get Your Gym Online
            </Link>
          </div>
        </header>

        {(!desk || movedOn) && said}

        <section {...sheet({ className: s.board })}>
          <label className="field">
            <span className="t-label">Choose A Gym</span>
            <select
              value={selectedOrgId}
              onChange={(event) => {
                // A confirmation slip names one gym. Moving the desk to
                // another gym while one is open would leave a slip on screen
                // that asks about a gym nobody is looking at any more.
                setPendingStanding(null);
                // An armed button names one gym, the same way.
                setArmed(null);
                setSelectedOrgId(event.target.value);
              }}
              className="select"
            >
              <option value="">Select a gym...</option>
              {organizations.map((org) => (
                <option key={org.organization_id} value={org.organization_id}>
                  {desk && org.organization_name ? gymNamed(organizations, org.organization_id) : org.organization_name} ({org.status})
                </option>
              ))}
            </select>
          </label>

          {loadingSummary && <p className={desk ? s.reading : 't-muted mt-[var(--s4)]'}>Loading summary...</p>}

          {summary && summary.organization_id === selectedOrgId && (
            <div className={desk ? s.drops : 'mt-[var(--s5)] grid grid-cols-2 gap-[var(--s4)] sm:grid-cols-4'} data-gym={desk ? selectedGymName : undefined}>
              <div className={figure}>
                <p className="t-eyebrow">Active Athletes</p>
                <p className={figureSays(metricLabel(summary.board.activeAthletes))}>{metricLabel(summary.board.activeAthletes)}</p>
              </div>
              <div className={figure}>
                <p className="t-eyebrow">Sessions (30d)</p>
                <p className={figureSays(metricLabel(summary.board.trainingSessions30Days))}>{metricLabel(summary.board.trainingSessions30Days)}</p>
              </div>
              <div className={figure}>
                <p className="t-eyebrow">Coach Reviews (30d)</p>
                <p className={figureSays(metricLabel(summary.board.coachReviews30Days))}>{metricLabel(summary.board.coachReviews30Days)}</p>
              </div>
              <div className={figure}>
                <p className="t-eyebrow">SHADOW Uses (30d)</p>
                <p className={figureSays(flooredLabel(summary.shadow_uses))}>{flooredLabel(summary.shadow_uses)}</p>
              </div>
              <div className={figure}>
                <p className="t-eyebrow">On the floor now</p>
                <p className={figureSays(flooredLabel(summary.on_the_floor))}>{flooredLabel(summary.on_the_floor)}</p>
              </div>
            </div>
          )}
        </section>

        <Lines desk={desk}>
        <section {...sheet(onTheLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Add Staff Or A Gym Admin</h2>
          <p className="t-body mt-[var(--s3)]">
            Gives an email address a role in the selected gym. Nothing is emailed.
          </p>
          <div className="mt-[var(--s4)] space-y-[var(--s4)]">
            <label className="field">
              <span className="t-label">Email</span>
              <input
                type="email"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="name@example.org"
                className="input"
              />
            </label>
            <label className="field">
              <span className="t-label">Role</span>
              <select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value)}
                className="select"
              >
                {INVITABLE_ROLES.map((role) => (
                  <option key={role.value} value={role.value}>{role.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={isBusy || !selectedOrgId}
              data-armed={desk && isArmed('invite') ? true : undefined}
              onClick={(event) => pressToWrite(event, 'invite', inviteStaff)}
              className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buttonLabel('invite', 'Add To Gym')}
            </button>
          </div>
          {saidOn('invite')}
        </section>

        <section {...sheet(onTheLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Organization Admin</h2>
          <p className="t-body mt-[var(--s3)]">
            Promote an existing member of the selected gym to organization admin, or hand the seat from
            one admin to another in a single step. Every account involved has its sessions revoked.
          </p>

          <div className="mt-[var(--s5)] space-y-[var(--s3)] border-t border-[color:var(--hide-700)] pt-[var(--s4)]">
            <p className="t-eyebrow">Promote to organization admin</p>
            <label className="field">
              <span className="t-label">Account ID (already a member of this gym)</span>
              <input
                type="text"
                value={promoteAccountId}
                onChange={(event) => setPromoteAccountId(event.target.value)}
                placeholder="account-id"
                className="input font-mono"
              />
            </label>
            <button
              type="button"
              disabled={isBusy || !selectedOrgId}
              data-armed={desk && isArmed('promote') ? true : undefined}
              onClick={(event) => pressToWrite(event, 'promote', promoteToOrganizationAdmin)}
              className="btn btn--ghost w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buttonLabel('promote', 'Promote To Organization Admin')}
            </button>
          </div>

          <div className="mt-[var(--s5)] space-y-[var(--s3)] border-t border-[color:var(--hide-700)] pt-[var(--s4)]">
            <p className="t-eyebrow">Transfer the admin seat</p>
            <label className="field">
              <span className="t-label">Current admin&apos;s account ID</span>
              <input
                type="text"
                value={transferFromAccountId}
                onChange={(event) => setTransferFromAccountId(event.target.value)}
                placeholder="current-admin-account-id"
                className="input font-mono"
              />
            </label>
            <label className="field">
              <span className="t-label">Incoming admin&apos;s account ID</span>
              <input
                type="text"
                value={transferToAccountId}
                onChange={(event) => setTransferToAccountId(event.target.value)}
                placeholder="incoming-admin-account-id"
                className="input font-mono"
              />
            </label>
            <label className="field">
              <span className="t-label">Move the outgoing admin to</span>
              <select
                value={transferDemoteRole}
                onChange={(event) => setTransferDemoteRole(event.target.value)}
                className="select"
              >
                {DEMOTE_ROLES.map((role) => (
                  <option key={role.value} value={role.value}>{role.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={isBusy || !selectedOrgId}
              data-armed={desk && isArmed('transfer') ? true : undefined}
              onClick={(event) => pressToWrite(event, 'transfer', transferOrganizationAdminSeat)}
              className="btn btn--ghost w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buttonLabel('transfer', 'Transfer Admin Seat')}
            </button>
          </div>
          {saidOn('admin')}
        </section>

        {/* Closing a gym used to be one option in a four-button status
            dropdown reading "Set active / Set inactive / Set suspended / Set
            pending", and the only sentence that named the consequence --
            "Every session scoped to this gym was revoked" -- appeared AFTER
            the change had already gone through. The owner asked whether a
            platform admin can delete an organization; the answer is that
            there is no delete, and this is the control that was already doing
            the job people were looking for a delete to do. So it is named for
            the job, the consequences are stated before the click rather than
            after it, and the fact that it is NOT a deletion is on the form
            itself, where the question gets asked. */}
        <section data-kept="" {...sheet(onTheLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Close A Gym</h2>

          <p className="t-eyebrow mt-[var(--s4)]">Standing right now</p>
          {selectedStanding ? (
            <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
              <span className={selectedStanding.badgeClass}>
                <i aria-hidden="true">{selectedStanding.glyph}</i>
                {selectedStanding.label}
              </span>
              <span className={desk ? `t-body ${s.stand}` : 't-body'}>
                <strong>{selectedGymName}</strong> — {selectedStanding.meaning}
              </span>
            </div>
          ) : (
            <p className="t-body mt-[var(--s3)]">
              Choose a gym above and this desk will tell you where it stands.
            </p>
          )}

          {/* The room's own Feel line is "paper forms", and this is the form.
              .btn--lever rather than .btn--ghost because the ground here is
              paper: ppbf.css documents ghost-on-light as grey-on-grey. */}
          <div className="mat-paper mt-[var(--s5)] rounded-[var(--r-md)] p-[var(--s5)]">
            <p className="t-eyebrow">Before you close it</p>
            <p className="t-body mt-[var(--s3)]">
              Read this first. Closing a gym takes it off the platform the moment you confirm, and it
              reaches everybody who works there.
            </p>
            <ul className="t-body mt-[var(--s3)] list-disc space-y-[var(--s2)] pl-[var(--s5)]">
              {/* "and nobody can sign back in" was not true of the person
                  reading it. signInWithMicrosoft refuses a non-active
                  organization only for accounts that are NOT platform owners
                  (src/server/pilot/auth.ts), so the owner keeps a way in --
                  which is the whole reason a closed gym can be opened again,
                  and exactly the reassurance somebody hesitating over this
                  button needs. A warning that overstates is still a warning
                  that is wrong. */}
              <li>
                <strong>Everyone is signed out.</strong> Every session scoped to this gym is revoked
                — coaches, staff, board, volunteers, athletes — and none of them can sign
                back in while it is closed. You still can: a platform owner is the one sign-in a
                closed gym still lets through, which is how it gets opened again.
              </li>
              <li>
                <strong>Nothing is deleted.</strong> Closing is not a delete, and there is no delete on
                this desk. Athletes, training sessions, notes, consents and audit records all stay
                exactly where they are.
              </li>
              <li>
                <strong>You can open it again.</strong> Set the gym open whenever you want it back and
                everyone signs in as normal. Nothing has to be rebuilt.
              </li>
            </ul>
            <button
              type="button"
              disabled={isBusy || !selectedOrgId}
              onClick={() => askForStanding(CLOSED_STATUS)}
              className="btn--lever mt-[var(--s4)] w-full justify-center disabled:cursor-not-allowed disabled:opacity-50"
            >
              {STANDING_CHANGE[CLOSED_STATUS].trigger}
            </button>
          </div>

          {!pendingStanding && saidOn('standing')}

          <div className="mt-[var(--s5)] space-y-[var(--s3)] border-t border-[color:var(--hide-700)] pt-[var(--s4)]">
            <p className="t-eyebrow">The other standings</p>
            <p className="t-body">
              Opening a gym is the way back from every standing on this desk, and it is the one that
              asks nothing of you first — it revokes nothing. A hold and a not-open-yet sign
              everybody out exactly the way closing does, so this desk asks you to confirm those the
              same way.
            </p>
            <div className="grid gap-[var(--s3)] sm:grid-cols-3">
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                onClick={() => void changeOrganizationStatus('active')}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {/* One press by design (STANDING_CHANGE), so the press itself
                    names the gym it opens. */}
                {selectedOrgId ? `Open ${selectedGymName}` : 'Open This Gym'}
              </button>
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                onClick={() => askForStanding('suspended')}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {STANDING_CHANGE.suspended.trigger}
              </button>
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                onClick={() => askForStanding('pending')}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {STANDING_CHANGE.pending.trigger}
              </button>
            </div>
            {/* #514's move: a machine identifier belongs in a mono line of its
                own, not deleted out of the room and not left sitting in the
                clerk's prose. These are the values the status column stores
                and the audit event records, and the line is generated from
                ORG_STATUSES rather than typed out, so a standing that this
                desk can set can never quietly go missing from the list of the
                standings this desk can set. */}
            <p className="t-muted">
              Filed as{' '}
              {ORG_STATUSES.map((status, index) => (
                <span key={status}>
                  {index === 0 ? null : index === ORG_STATUSES.length - 1 ? ' and ' : ', '}
                  <span className="t-data">{status}</span> ({GYM_STANDING[status].label})
                </span>
              ))}
              .
            </p>
          </div>

          {/* The confirmation. Law 7 -- a demand for confirmation is a stamp:
              it sits in the flow and waits. Deliberately the same .pickconfirm
              /admin's bulk delete already uses, and deliberately not an
              overlay with a backdrop a stray click dismisses. The two buttons
              are the two ways out, cancel first in the DOM so the first thing
              a keyboard user reaches and the first thing a screen reader
              announces after the warning is the way back. */}
          {pendingStanding && (
            <article
              ref={standingConfirmRef}
              className={desk ? `pickconfirm mt-[var(--s5)] ${s.slip}` : 'pickconfirm mt-[var(--s5)]'}
              role="alertdialog"
              aria-modal="true"
              aria-label="Confirm a change to this gym"
            >
              <h3 className="pickconfirm-title">{STANDING_CHANGE[pendingStanding].title(selectedGymName)}</h3>
              <p className="pickconfirm-body">{STANDING_CHANGE[pendingStanding].body}</p>
              <ul className="pickconfirm-list">
                <li>Every session scoped to this gym is revoked — everybody there is signed out.</li>
                <li>No records are deleted. Everything this gym holds stays on file.</li>
                <li>Reversible — open the gym again and everybody signs back in as normal.</li>
              </ul>
              <div className="pickconfirm-actions">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setPendingStanding(null)}
                  className="btn disabled:cursor-not-allowed disabled:opacity-50"
                >
                  KEEP IT AS IT IS
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  aria-busy={isBusy}
                  onClick={() => void confirmStandingChange()}
                  className="btn btn--danger disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBusy ? 'WORKING...' : STANDING_CHANGE[pendingStanding].confirmLabel}
                </button>
              </div>
            </article>
          )}
          {pendingStanding && saidOn('standing')}
        </section>

        <section {...sheet(onTheLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Account Status</h2>
          <p className="t-body mt-[var(--s3)]">
            Disable or restore the whole login of any coach, staff, volunteer, board, or admin account in the selected gym.
            Someone in two gyms is shut out of both; to end one gym only, use Gym Membership.
            A parent account can be disabled here but not restored: the gym&apos;s own admin invites that parent
            again. Athlete accounts are refused here by design — that credential belongs to the gym&apos;s own
            admin.
          </p>
          <div className="mt-[var(--s4)] space-y-[var(--s3)]">
            <label className="field">
              <span className="t-label">Account ID</span>
              <input
                type="text"
                value={statusAccountId}
                onChange={(event) => setStatusAccountId(event.target.value)}
                placeholder="account-id"
                className="input font-mono"
              />
            </label>
            <div className="grid gap-[var(--s3)] sm:grid-cols-2">
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                data-armed={desk && isArmed('disable') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'disable', () => changeAccountStatus(false))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('disable', 'Disable Account')}
              </button>
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                data-armed={desk && isArmed('restore') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'restore', () => changeAccountStatus(true))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('restore', 'Restore Account')}
              </button>
            </div>
          </div>
          {saidOn('account')}
        </section>

        <section {...sheet(onTheLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Gym Membership</h2>
          <p className="t-body mt-[var(--s3)]">
            On sets one account&apos;s role in the selected gym and switches its membership on; Off changes no role.
            When no other gym has them, this is their own gym and role, their login goes on or off with it, and they
            are signed out on every device. When another gym has them, only this gym&apos;s side changes, and someone
            not in this gym yet is asked: nothing changes until they accept. Membership Off takes that question back.
          </p>
          <div className="mt-[var(--s4)] space-y-[var(--s3)]">
            <label className="field">
              <span className="t-label">Account ID</span>
              <input
                type="text"
                value={membershipAccountId}
                onChange={(event) => {
                  disarmIf('memberOn', 'memberOff');
                  setMembershipAccountId(event.target.value);
                }}
                placeholder="account-id"
                className="input font-mono"
              />
            </label>
            <label className="field">
              <span className="t-label">Role</span>
              <select
                value={membershipRole}
                onChange={(event) => {
                  disarmIf('memberOn', 'memberOff');
                  setMembershipRole(event.target.value);
                }}
                className="select"
              >
                {MEMBERSHIP_ROLES.map((role) => (
                  <option key={role.value} value={role.value}>
                    {role.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-[var(--s3)] sm:grid-cols-2">
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                data-armed={desk && isArmed('memberOn') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'memberOn', () => changeMembership(true))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('memberOn', 'Set Role, Membership On')}
              </button>
              <button
                type="button"
                disabled={isBusy || !selectedOrgId}
                data-armed={desk && isArmed('memberOff') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'memberOff', () => changeMembership(false))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('memberOff', 'Membership Off')}
              </button>
            </div>
          </div>
          {saidOn('member')}
        </section>

        <section {...sheet(everyLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Master SHADOW Access</h2>
          <p className="t-body mt-[var(--s3)]">
            Grants or revokes a standing, platform-wide privilege flag — not scoped to the gym selected
            above. Athlete and parent accounts are refused by the server; there is no legitimate reason
            for a minor-linked account to hold cross-organization access.
          </p>
          <div className="mt-[var(--s4)] space-y-[var(--s3)]">
            <label className="field">
              <span className="t-label">Account ID</span>
              <input
                type="text"
                value={shadowAccountId}
                onChange={(event) => setShadowAccountId(event.target.value)}
                placeholder="account-id"
                className="input font-mono"
              />
            </label>
            <div className="grid gap-[var(--s3)] sm:grid-cols-2">
              <button
                type="button"
                disabled={isBusy}
                data-armed={desk && isArmed('grant') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'grant', () => changeMasterShadowAccess(true))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('grant', 'Grant Access')}
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-armed={desk && isArmed('revoke') ? true : undefined}
                onClick={(event) => pressToWrite(event, 'revoke', () => changeMasterShadowAccess(false))}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-50"
              >
                {buttonLabel('revoke', 'Revoke Access')}
              </button>
            </div>
          </div>
          {saidOn('shadow')}
        </section>

        <section {...sheet(everyLine)}>
          <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Reset Microsoft Sign-In</h2>
          <p className="t-body mt-[var(--s3)]">
            Any other account, in any gym, not only the gym selected above. If a Microsoft account is linked to the
            login, this unlinks it and signs them out on every device. Nothing is linked until they next sign in
            with Microsoft.
          </p>
          <div className="mt-[var(--s4)] space-y-[var(--s3)]">
            <label className="field">
              <span className="t-label">Account ID</span>
              <input
                type="text"
                value={unbindAccountId}
                onChange={(event) => {
                  disarmIf('unbind');
                  setUnbindAccountId(event.target.value);
                }}
                placeholder="account-id"
                className="input font-mono"
              />
            </label>
            <button
              type="button"
              disabled={isBusy}
              data-armed={desk && isArmed('unbind') ? true : undefined}
              onClick={(event) => pressToWrite(event, 'unbind', resetMicrosoftSignIn)}
              className="btn btn--ghost w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {buttonLabel('unbind', 'Reset Microsoft Sign-In')}
            </button>
          </div>
          {saidOn('unbind')}
        </section>
        </Lines>
      </div>
    </main>
  );
}
