'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDialogFocusTrap } from '@/src/lib/useDialogFocusTrap';
import { useOrganizationProfile } from '@/components/OrganizationProfileProvider';
import RoleSessionGate from '@/components/RoleSessionGate';
import RevenueFundingCenter from '@/components/RevenueFundingCenter';
import { isOrganizationAdminSessionRole, usePilotSession, type PilotSessionState } from '@/components/usePilotSession';
import ShadowChatButton from '@/components/ShadowChatButton';
import { apiBase } from '@/lib/apiBase';
import {
  EMPTY_SELECTION,
  describeCount,
  nextSelectAll,
  pruneToVisible,
  selectAllState,
  toggleSelected,
  type Selection,
} from '@/components/bulkSelection';
import { formatGymClock24, formatGymDateNumeric } from '@/src/lib/gymTime';
import { useRoomLook } from '@/components/look/roomLook';
import s from './OfficeDesk.module.css';

type CapabilityStatus = 'DRAFT' | 'ACTIVE' | 'BLOCKED' | 'ARCHIVED';
type CapabilityVisibility = 'Internal' | 'Role-Bound' | 'Public Placeholder';
type TabKey = 'overview' | 'library' | 'matrix' | 'builder' | 'revenue';
type AssignmentFilter = 'all' | 'assigned' | 'unassigned';
type MatrixFilter = 'all' | 'unassigned' | 'multi-role' | 'draft' | 'active';

type RoleName =
  | 'Athlete'
  | 'Coach'
  | 'Parent / Guardian'
  | 'Admin'
  | 'Board'
  | 'Safety'
  | 'Auditor'
  | 'Public';

interface Capability {
  id: number;
  capabilityId: string;
  name: string;
  group: string;
  status: CapabilityStatus;
  visibility: CapabilityVisibility;
  owner: string;
  assignedRoles: RoleName[];
  description: string;
  dependencies: string;
  notes: string;
  reviewNeeded: boolean;
  createdAt: string;
  updatedAt: string;
}

interface EventTrace {
  timestamp: string;
  action: string;
  detail: string;
}
const OWNER_OPTIONS = ['Operations', 'Program Team', 'Board Office', 'Safety Office', 'Admin Control'];
const CATEGORY_OPTIONS = ['Core Platform', 'Routing & Development', 'Safety & Compliance', 'Program Operations'];
const ROLE_OPTIONS: RoleName[] = [
  'Athlete',
  'Coach',
  'Parent / Guardian',
  'Admin',
  'Board',
  'Safety',
  'Auditor',
  'Public',
];

const seedCapabilityBlueprints: Array<{ capabilityId: string; name: string; group: string; status: CapabilityStatus; owner: string; roles: RoleName[]; description: string }> = [
  {
    capabilityId: 'CAP-001',
    name: 'Locker Rooms for Every Role',
    group: 'Core Platform',
    status: 'DRAFT',
    owner: 'Operations',
    roles: ['Athlete', 'Coach', 'Admin'],
    description: 'Role-based locker room entry points and contextual dashboards.',
  },
  {
    capabilityId: 'CAP-002',
    name: 'The Card File',
    group: 'Core Platform',
    status: 'ACTIVE',
    owner: 'Admin Control',
    roles: ['Admin', 'Board', 'Auditor'],
    description: 'Capability catalog and governance metadata index.',
  },
  {
    capabilityId: 'CAP-003',
    name: 'Map Your Fight',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Athlete', 'Coach'],
    description: 'Route guidance and mission-control view alignment.',
  },
  {
    capabilityId: 'CAP-004',
    name: 'Goal Intake and Routing Service',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Athlete', 'Coach', 'Admin'],
    description: 'Maps intake goals to the correct training or support route.',
  },
  {
    capabilityId: 'CAP-005',
    name: 'Development Route Factory',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Coach', 'Admin'],
    description: 'Builds route templates for progression, recovery, and competition paths.',
  },
  {
    capabilityId: 'CAP-006',
    name: 'Session Logging Service',
    group: 'Program Operations',
    status: 'ACTIVE',
    owner: 'Operations',
    roles: ['Athlete', 'Coach', 'Admin'],
    description: 'Captures execution notes and session outcomes for daily operations.',
  },
  {
    capabilityId: 'CAP-007',
    name: 'Safety Gate Matrix',
    group: 'Safety & Compliance',
    status: 'ACTIVE',
    owner: 'Safety Office',
    roles: ['Coach', 'Safety', 'Admin'],
    description: 'Evaluates risk signals and enforces progression boundaries.',
  },
  {
    capabilityId: 'CAP-008',
    name: 'Athlete Self-Service Portal',
    group: 'Core Platform',
    status: 'ACTIVE',
    owner: 'Operations',
    roles: ['Athlete'],
    description: 'Athlete-facing goals, readiness, check-ins, and daily tasks.',
  },
  {
    capabilityId: 'CAP-009',
    name: 'Guardian Portal',
    group: 'Core Platform',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Parent / Guardian', 'Admin'],
    description: 'Family communication, progress visibility, and support workflows.',
  },
  {
    capabilityId: 'CAP-010',
    name: 'Public Portal',
    group: 'Core Platform',
    status: 'ACTIVE',
    owner: 'Operations',
    roles: ['Public', 'Admin'],
    description: 'Public-facing storytelling, onboarding, and safe access routes.',
  },
  {
    capabilityId: 'CAP-011',
    name: 'Grant and Impact Reporting Engine',
    group: 'Program Operations',
    status: 'DRAFT',
    owner: 'Board Office',
    roles: ['Board', 'Admin', 'Auditor'],
    description: 'Compiles outcomes and evidence trails for grants and governance.',
  },
  {
    capabilityId: 'CAP-012',
    name: 'Payment Service (Gated)',
    group: 'Program Operations',
    status: 'BLOCKED',
    owner: 'Admin Control',
    roles: ['Admin', 'Board'],
    description: 'Reserved payment lane covering donations, recurring giving, class fees, and B2B wholesale invoicing — scope and integration contract in docs/PAYMENT_SERVICE_SLOT.md; blocked pending backend and compliance sign-off.',
  },
  {
    capabilityId: 'CAP-013',
    name: 'Continuity Ledger and Digital Operating Map',
    group: 'Program Operations',
    status: 'DRAFT',
    owner: 'Board Office',
    roles: ['Admin', 'Board', 'Auditor'],
    description: 'Tracks evolution of systems, controls, and platform continuity.',
  },
  {
    capabilityId: 'SHADOW-CHAT-001',
    name: 'SHADOW Chats Command Surface',
    group: 'Core Platform',
    status: 'ACTIVE',
    owner: 'Admin Control',
    roles: ['Athlete', 'Coach', 'Admin', 'Board'],
    description: 'Role-scoped SHADOW conversational command surface for guided operations.',
  },
  {
    capabilityId: 'SHADOW-AI-001',
    name: 'SHADOW AI Assistance Layer',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Coach', 'Admin', 'Safety'],
    description: 'AI-assisted recommendations with explicit human approval guardrails.',
  },
  {
    capabilityId: 'SHADOW-ML-001',
    name: 'SHADOW ML Readiness Analysis',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Safety Office',
    roles: ['Coach', 'Safety', 'Admin'],
    description: 'Model-backed readiness pattern detection for safer assignment decisions.',
  },
  {
    capabilityId: 'SHADOW-ML-002',
    name: 'SHADOW Video Analysis Intelligence',
    group: 'Routing & Development',
    status: 'DRAFT',
    owner: 'Program Team',
    roles: ['Coach', 'Admin'],
    description: 'Planned AI/ML video signal support for technique and safety review workflows.',
  },
  {
    capabilityId: 'SAFE-001',
    name: 'Compliance Violation Escalation Center',
    group: 'Safety & Compliance',
    status: 'ACTIVE',
    owner: 'Safety Office',
    roles: ['Safety', 'Admin', 'Board'],
    description: 'Tracks violation states, escalations, and resolution workflow history.',
  },
  {
    capabilityId: 'OPS-001',
    name: 'Operations',
    group: 'Program Operations',
    status: 'ACTIVE',
    owner: 'Operations',
    roles: ['Admin', 'Coach', 'Board'],
    description: 'Command view for daily priorities, workspace routing, and system posture.',
  },
  {
    capabilityId: 'REV-001',
    name: 'Revenue and Funding Center',
    group: 'Program Operations',
    status: 'ACTIVE',
    owner: 'Board Office',
    roles: ['Admin', 'Board', 'Auditor'],
    description: 'Revenue operations and funding workflow orchestration center.',
  },
];

const INTEGRATION_STUBS = [
  'Capability CRUD adapter (replace localStorage repository)',
  'Role-assignment policy adapter (replace local matrix toggles)',
  'Audit telemetry dispatcher (replace local event trace list)',
  'Authoritative timestamp source (replace local Date values)',
  'Track-capability mapping service (replace preview map)',
];

// `missing` is what the board says when a cut comes back empty. The button
// labels read as commands ("Show Only Draft") and do not fit inside a sentence,
// so each option carries the noun phrase its own empty state needs.
/**
 * WHAT A BULK ACTION MAY BE.
 *
 * Split by REVERSIBILITY rather than by what it touches, because that is the
 * only distinction the confirmation has to carry. A status change writes one
 * field; a delete takes the record off the registry entirely and there is no
 * server-side trash to fish it back out of.
 */
type BulkAction =
  | { kind: 'status'; status: CapabilityStatus }
  | { kind: 'assign'; role: RoleName }
  | { kind: 'unassign'; role: RoleName }
  | { kind: 'delete' };

function describeBulkAction(action: BulkAction, count: number): string {
  const what = describeCount(count);
  switch (action.kind) {
    case 'status':
      return `Set ${what} to ${action.status}`;
    case 'assign':
      return `Give ${what} to ${action.role}`;
    case 'unassign':
      return `Take ${what} away from ${action.role}`;
    case 'delete':
      return `Delete ${what} from the registry`;
  }
}

/** Only one of these cannot be walked back by doing the opposite thing. */
function isDestructive(action: BulkAction): boolean {
  return action.kind === 'delete';
}

const MATRIX_FILTER_OPTIONS: Array<{ id: MatrixFilter; label: string; missing: string }> = [
  { id: 'all', label: 'Show All', missing: 'capabilities' },
  { id: 'unassigned', label: 'Show Only Unassigned', missing: 'capabilities without a role' },
  { id: 'multi-role', label: 'Show Only Multi-Role', missing: 'capabilities held by more than one role' },
  { id: 'draft', label: 'Show Only Draft', missing: 'capabilities still in draft' },
  { id: 'active', label: 'Show Only Active', missing: 'active capabilities' },
];

const SECTIONS: Array<{ id: TabKey; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'library', label: 'Capability Library' },
  { id: 'matrix', label: 'Assignment Board' },
  { id: 'builder', label: 'Capability Builder' },
  { id: 'revenue', label: 'Revenue & Funding Center' },
];
const TAB_KEY_SET = new Set<TabKey>(SECTIONS.map((section) => section.id));

function parseTabKey(raw: string | null): TabKey | null {
  if (!raw) {
    return null;
  }

  return TAB_KEY_SET.has(raw as TabKey) ? (raw as TabKey) : null;
}

const fallbackCapabilities: Capability[] = seedCapabilityBlueprints.map((item, index) => {
  const nowIso = new Date().toISOString();
  return {
    id: index + 1,
    capabilityId: item.capabilityId,
    name: item.name,
    group: item.group,
    status: item.status,
    visibility: item.capabilityId.startsWith('SHADOW-') ? 'Internal' : 'Role-Bound',
    owner: item.owner,
    assignedRoles: item.roles,
    description: item.description,
    dependencies: '',
    notes: '',
    reviewNeeded: item.status === 'DRAFT',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
});

function toCapabilityStatus(raw: unknown): CapabilityStatus {
  if (typeof raw !== 'string') return 'DRAFT';
  const statusCandidate = raw.toUpperCase();
  if (statusCandidate === 'ACTIVE') return 'ACTIVE';
  if (statusCandidate === 'BLOCKED') return 'BLOCKED';
  if (statusCandidate === 'ARCHIVED') return 'ARCHIVED';
  return 'DRAFT';
}

function toRoleList(raw: unknown): RoleName[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((role): role is RoleName => ROLE_OPTIONS.includes(role as RoleName));
}

function withFallback(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
}

function toCapabilityId(raw: unknown, index: number): string {
  return withFallback(raw, `CAP-${String(index + 1).padStart(3, '0')}`);
}

function toVisibility(raw: unknown): CapabilityVisibility {
  if (raw === 'Internal' || raw === 'Role-Bound' || raw === 'Public Placeholder') {
    return raw;
  }
  return 'Role-Bound';
}

function toIsoDate(raw: unknown, fallbackIso: string): string {
  return typeof raw === 'string' ? raw : fallbackIso;
}

function hydrateCapability(source: Partial<Capability>, index: number): Capability {
  const nowIso = new Date().toISOString();
  const capabilityName = withFallback(source.name, `Capability ${index + 1}`);
  const status = toCapabilityStatus(source.status);
  const assignedRoles = toRoleList(source.assignedRoles);
  return {
    id: typeof source.id === 'number' ? source.id : index + 1,
    capabilityId: toCapabilityId(source.capabilityId, index),
    name: capabilityName,
    group: withFallback(source.group, 'General'),
    status,
    visibility: toVisibility(source.visibility),
    owner: withFallback(source.owner, 'Operations'),
    assignedRoles,
    description: withFallback(source.description, `${capabilityName} capability definition pending detailed admin notes.`),
    dependencies: typeof source.dependencies === 'string' ? source.dependencies : '',
    notes: typeof source.notes === 'string' ? source.notes : '',
    reviewNeeded: typeof source.reviewNeeded === 'boolean' ? source.reviewNeeded : status === 'DRAFT',
    createdAt: toIsoDate(source.createdAt, nowIso),
    updatedAt: toIsoDate(source.updatedAt, nowIso),
  };
}

/**
 * One save lane per autosaved record.
 *
 * The autosave effects below each POST the WHOLE record when it differs from
 * what the server holds, and used to do so concurrently: two quick clicks started two
 * overlapping requests, and whichever finished last wrote its snapshot last --
 * so the older click could overwrite the newer one on the server, and a stale
 * success could wipe the failure banner a newer save had just earned (found by
 * review on #618; the same race sat in all three effects).
 *
 * The lane serializes: at most one POST in flight, and while one is out the
 * NEWEST snapshot waits its turn. Intermediates are dropped, not queued behind
 * each other -- the body is the whole record, so only the latest matters. A
 * completion that is not the latest send says nothing to the banner; the
 * banner only ever reports the outcome of the newest write.
 *
 * Two failure wordings on purpose. An HTTP refusal is definite: the server
 * answered and said no, so "not saved, lost on reload" is the truth. A thrown
 * fetch is NOT definite -- the connection died with no response, and the
 * server may have committed the write before it did -- so that branch claims
 * only what is known: the save was not confirmed.
 *
 * OPENING THE PAGE IS NOT A SAVE. The lane remembers what the server holds --
 * the record as loaded, then each confirmed save -- and sends only a value that
 * differs from it. Sending on load made every view a write, and let a tab that
 * had merely sat open overwrite another admin's work. After a failed save what
 * the server holds is unknown, so the next change is always sent. A stale tab
 * that is then edited still writes its whole record: the routes take no version.
 */
function useAutosaveLane<T>(
  loaded: T | null,
  value: T,
  send: (snapshot: T) => Promise<Response>,
  refusalNoun: string,
  setError: (message: string) => void,
) {
  // server: the record the server holds, serialized. undefined = not read yet,
  // null = unknown (a save failed).
  const lane = useRef<{ inFlight: boolean; queued: { snapshot: T } | null; server: string | null | undefined }>({
    inFlight: false,
    queued: null,
    server: undefined,
  });
  // The send closure is rebuilt every render; naming it as a dependency of
  // the save effect would refire that effect on renders where nothing
  // changed. It is read through a ref instead, synced in its own effect --
  // declared FIRST, because effects run in declaration order, so the save
  // effect below always sees the closure from the same render.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  useEffect(() => {
    if (loaded === null) {
      return;
    }
    const state = lane.current;
    if (state.server === undefined) {
      state.server = JSON.stringify(loaded);
    }
    if (state.inFlight) {
      state.queued = { snapshot: value };
      return;
    }
    if (JSON.stringify(value) === state.server) {
      // Back to what is stored: nothing to send, and nothing left unsaved.
      setError('');
      return;
    }

    const run = async (snapshot: T): Promise<void> => {
      state.inFlight = true;
      let message: string | null = null;
      try {
        const response = await sendRef.current(snapshot);
        if (!response.ok) {
          message = `${await readResponseError(response, refusalNoun)}. This change is not saved and will be lost on reload.`;
        }
      } catch (error) {
        message = `${toErrorMessage(error, refusalNoun)}. The save was not confirmed -- it may or may not have been stored. Reload to see what the server kept.`;
      }
      state.inFlight = false;
      state.server = message === null ? JSON.stringify(snapshot) : null;
      const queued = state.queued;
      state.queued = null;
      if (queued !== null && JSON.stringify(queued.snapshot) !== state.server) {
        // A newer snapshot superseded this one while it was out. Its outcome
        // is stale -- say nothing, send the newest.
        return run(queued.snapshot);
      }
      setError(message ?? '');
    };

    void run(value);
    // refusalNoun is a literal and setError a useState setter: both are
    // render-stable, so only the load and the record itself refire this.
  }, [loaded, value, refusalNoun, setError]);
}

async function readResponseError(response: Response, fallback: string): Promise<string> {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return payload?.error || fallback;
}

function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatDateLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown date';
  }
  return formatGymDateNumeric(date) ?? '';
}

function AdminCapabilitiesConsole({ pilotSession }: { readonly pilotSession: PilotSessionState }) {
  const gym = useOrganizationProfile();
  // The new look (issue #3131) is a desk: the same reads, words and presses, laid out by OfficeDesk.module.css.
  const desk = useRoomLook('officeHome') === 'new';
  // The People console is organization-scoped; every route behind it rejects a
  // platform owner. Showing the entry point to someone who can only receive a
  // 403 from it is worse than not showing it at all -- they get Organization
  // Provisioning instead, which is the surface that actually does their job.
  const canManagePeople = isOrganizationAdminSessionRole(pilotSession.role);
  // The organization provisioning links that used to sit here were for the
  // platform owner, who now gets the per-gym notice (see the role switch below)
  // and reaches provisioning from there; an organization admin following them
  // landed on a refusal.
  const [capabilities, setCapabilities] = useState<Capability[]>(fallbackCapabilities);
  // What each load returned, or null until it has.
  const [loadedCapabilities, setLoadedCapabilities] = useState<Capability[] | null>(null);
  const [loadedGymCapabilityAccess, setLoadedGymCapabilityAccess] = useState<Record<string, boolean> | null>(null);
  const gymCapabilityHydrated = loadedGymCapabilityAccess !== null;
  // Until the registry is read, the list on screen is a placeholder the load
  // replaces, so nothing on it can be picked or changed.
  const registryUnread = loadedCapabilities === null;
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    if (typeof window === 'undefined') {
      return 'overview';
    }

    return parseTabKey(new URLSearchParams(window.location.search).get('tab')) ?? 'overview';
  });

  const [searchQuery, setSearchQuery] = useState('');
  const [filterRole, setFilterRole] = useState<'ALL' | RoleName>('ALL');
  const [filterCategory, setFilterCategory] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState<'ALL' | CapabilityStatus>('ALL');
  const [filterOwner, setFilterOwner] = useState('ALL');
  const [filterVisibility, setFilterVisibility] = useState<'ALL' | CapabilityVisibility>('ALL');
  const [filterAssignment, setFilterAssignment] = useState<AssignmentFilter>('all');
  const [matrixFilter, setMatrixFilter] = useState<MatrixFilter>('all');

  const [expandedCapabilityId, setExpandedCapabilityId] = useState<number | null>(null);
  const [assignmentFocusId, setAssignmentFocusId] = useState<number | null>(null);

  /* ---- multi-select and bulk actions ------------------------------------
     Nothing in this platform could act on more than one row at a time, so an
     administrator clearing thirty capabilities cleared them thirty times. The
     rule for what happens to a selection when the FILTER moves under it is in
     components/bulkSelection.ts, tested there, and it is the part of this
     feature that can actually hurt somebody. */
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [pendingBulk, setPendingBulk] = useState<BulkAction | null>(null);
  // closeOnEscape: false -- Law 7's own comment on this confirmation is
  // explicit that CANCEL and the delete button are the only two ways out;
  // an incidental Escape must not become a third, undocumented one.
  const bulkDeleteRef = useDialogFocusTrap<HTMLElement>({
    open: pendingBulk !== null,
    onClose: () => setPendingBulk(null),
    closeOnEscape: false,
  });
  const [bulkRole, setBulkRole] = useState<RoleName>('Admin');
  /**
   * The one step back.
   *
   * The registry is stored as a whole array — the save effect POSTs
   * `capabilities` entire — so putting the previous array back is a complete,
   * exact reversal of any bulk action including a delete. That is why an undo
   * is offered here at all, and it is why it is honest to offer one: this is
   * not a soft-delete flag pretending to be an undo.
   *
   * ITS LIFETIME IS THIS SCREEN. There is no server-side history, so a reload
   * or a walk to another tab is the end of it. The offer says exactly that
   * rather than implying a safety net that is not there — the pattern
   * admin/athletes/page.tsx set, where the reversal and its limits are both
   * stated in words next to the button.
   */
  const [undoOffer, setUndoOffer] = useState<{ label: string; snapshot: Capability[] } | null>(null);

  const [editingCapabilityId, setEditingCapabilityId] = useState<number | null>(null);
  const [builderName, setBuilderName] = useState('');
  const [builderCapabilityId, setBuilderCapabilityId] = useState('');
  const [builderCategory, setBuilderCategory] = useState('Core Platform');
  const [builderDescription, setBuilderDescription] = useState('');
  const [builderPrimaryRole, setBuilderPrimaryRole] = useState<RoleName>('Admin');
  const [builderSecondaryRoles, setBuilderSecondaryRoles] = useState<RoleName[]>([]);
  const [builderStatus, setBuilderStatus] = useState<CapabilityStatus>('DRAFT');
  const [builderVisibility, setBuilderVisibility] = useState<CapabilityVisibility>('Role-Bound');
  const [builderOwner, setBuilderOwner] = useState('Operations');
  const [builderDependencies, setBuilderDependencies] = useState('');
  const [builderNotes, setBuilderNotes] = useState('');

  const [eventTraces, setEventTraces] = useState<EventTrace[]>([]);
  // Folded away in the old look, open from the start on the desk, until somebody presses the button.
  const [telemetryAsked, setTelemetryAsked] = useState<boolean | null>(null);
  const showTelemetry = telemetryAsked ?? desk;
  const [showIntegrationStubs, setShowIntegrationStubs] = useState(false);
  const [gymCapabilityAccess, setGymCapabilityAccess] = useState<Record<string, boolean>>({});
  const [capabilityStoreError, setCapabilityStoreError] = useState('');
  const [gymCapabilityStoreError, setGymCapabilityStoreError] = useState('');

  function logTrace(action: string, detail: string) {
    const trace: EventTrace = {
      timestamp: formatGymClock24(new Date(), { seconds: true }) ?? '',
      action,
      detail,
    };

    setEventTraces((current) => [trace, ...current].slice(0, 40));
  }

  // The loaded records are what release the save effects below, so they stay
  // null whenever a load fails: saving the on-screen seed over a record that
  // was never read would destroy the stored registry.
  useEffect(() => {
    // A run React has torn down (Strict Mode runs effects twice in development)
    // sets nothing: two answers can differ, and the second would read as an edit.
    let superseded = false;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/admin/capabilities`, {
          method: 'GET',
          credentials: 'include',
        });

        if (!response.ok) {
          const reason = await readResponseError(response, 'Capability registry could not be loaded');
          if (!superseded) {
            setCapabilityStoreError(`${reason}. The list below is a starting template and editing is off until the registry loads.`);
          }
          return;
        }

        const payload = (await response.json()) as { capabilities?: Partial<Capability>[]; stored?: boolean };
        if (superseded) {
          return;
        }
        let loaded = fallbackCapabilities;
        if (Array.isArray(payload.capabilities) && (payload.capabilities.length > 0 || payload.stored === true)) {
          // A stored registry is authoritative and is shown exactly as stored.
          // The seed blueprints used to be merged in here, which made archiving
          // impossible: a capability an administrator removed was added back on
          // the next load and then written to the registry by the save effect
          // below, so the record drifted toward the template no matter what the
          // gym decided. The seeds remain the starting point for a gym that has
          // no registry yet -- that is the initial state at `useState`, not this.
          // A registry saved EMPTY is stored too, and shows empty.
          loaded = payload.capabilities.map((item, index) => hydrateCapability(item, index));
          setCapabilities(loaded);
        }
        setLoadedCapabilities(loaded);
      } catch (error) {
        if (!superseded) {
          setCapabilityStoreError(
            `${toErrorMessage(error, 'Capability registry could not be loaded')}. The list below is a starting template and editing is off until the registry loads.`,
          );
        }
      }
    })();
    return () => {
      superseded = true;
    };
  }, []);

  useAutosaveLane(
    loadedCapabilities,
    capabilities,
    (snapshot) =>
      fetch(`${apiBase()}/api/pilot/admin/capabilities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ capabilities: snapshot }),
      }),
    'Capability registry could not be saved',
    setCapabilityStoreError,
  );

  useEffect(() => {
    let superseded = false; // see the registry load above
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/admin/gym-capabilities`, {
          method: 'GET',
          credentials: 'include',
        });

        if (!response.ok) {
          const reason = await readResponseError(response, 'Gym capability access could not be loaded');
          if (!superseded) {
            setGymCapabilityStoreError(`${reason}. Gym admin access changes are not being saved.`);
          }
          return;
        }

        const payload = (await response.json()) as { capabilityAccess?: Record<string, boolean> };
        if (superseded) {
          return;
        }
        const loaded = payload.capabilityAccess || {};
        setGymCapabilityAccess(loaded);
        setLoadedGymCapabilityAccess(loaded);
      } catch (error) {
        if (!superseded) {
          setGymCapabilityStoreError(
            `${toErrorMessage(error, 'Gym capability access could not be loaded')}. Gym admin access changes are not being saved.`,
          );
        }
      }
    })();
    return () => {
      superseded = true;
    };
  }, []);

  useAutosaveLane(
    loadedGymCapabilityAccess,
    gymCapabilityAccess,
    (snapshot) =>
      fetch(`${apiBase()}/api/pilot/admin/gym-capabilities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ capabilityAccess: snapshot }),
      }),
    'Gym capability access could not be saved',
    setGymCapabilityStoreError,
  );

  const categoryOptions = useMemo(
    () => ['ALL', ...new Set([...CATEGORY_OPTIONS, ...capabilities.map((item) => item.group)])],
    [capabilities],
  );
  // The Set used to close before OWNER_OPTIONS was spread in, so every stock
  // owner appeared twice in the filter -- "Owner: Operations" listed above
  // "Owner: Operations" -- and React logged a duplicate-key error for each one.
  // Deduplicating across both sources is what categoryOptions above already does.
  const ownerOptions = useMemo(
    () => ['ALL', ...new Set([...capabilities.map((item) => item.owner), ...OWNER_OPTIONS])],
    [capabilities],
  );

  const filteredCapabilities = useMemo(() => {
    const normalizedQuery = searchQuery.toLowerCase().trim();

    return capabilities.filter((capability) => {
      const matchesQuery =
        !normalizedQuery ||
        capability.name.toLowerCase().includes(normalizedQuery) ||
        capability.capabilityId.toLowerCase().includes(normalizedQuery) ||
        capability.group.toLowerCase().includes(normalizedQuery) ||
        capability.description.toLowerCase().includes(normalizedQuery);

      const matchesRole = filterRole === 'ALL' || capability.assignedRoles.includes(filterRole);
      const matchesCategory = filterCategory === 'ALL' || capability.group === filterCategory;
      const matchesStatus = filterStatus === 'ALL' || capability.status === filterStatus;
      const matchesOwner = filterOwner === 'ALL' || capability.owner === filterOwner;
      const matchesVisibility = filterVisibility === 'ALL' || capability.visibility === filterVisibility;
      const matchesAssignment =
        filterAssignment === 'all' ||
        (filterAssignment === 'assigned' && capability.assignedRoles.length > 0) ||
        (filterAssignment === 'unassigned' && capability.assignedRoles.length === 0);

      return (
        matchesQuery &&
        matchesRole &&
        matchesCategory &&
        matchesStatus &&
        matchesOwner &&
        matchesVisibility &&
        matchesAssignment
      );
    });
  }, [capabilities, filterAssignment, filterCategory, filterOwner, filterRole, filterStatus, filterVisibility, searchQuery]);

  const matrixCapabilities = useMemo(() => {
    return capabilities.filter((capability) => {
      if (matrixFilter === 'unassigned') return capability.assignedRoles.length === 0;
      if (matrixFilter === 'multi-role') return capability.assignedRoles.length > 1;
      if (matrixFilter === 'draft') return capability.status === 'DRAFT';
      if (matrixFilter === 'active') return capability.status === 'ACTIVE';
      return true;
    });
  }, [capabilities, matrixFilter]);

  const dashboardCounts = useMemo(() => {
    const total = capabilities.length;
    const active = capabilities.filter((item) => item.status === 'ACTIVE').length;
    const draft = capabilities.filter((item) => item.status === 'DRAFT').length;
    const assigned = capabilities.filter((item) => item.assignedRoles.length > 0).length;
    const unassigned = capabilities.filter((item) => item.assignedRoles.length === 0).length;
    const archived = capabilities.filter((item) => item.status === 'ARCHIVED').length;

    return { total, active, draft, assigned, unassigned, archived };
  }, [capabilities]);

  const roleExposureSnapshot = useMemo(() => {
    return ROLE_OPTIONS.map((role) => ({
      role,
      count: capabilities.filter((capability) => capability.assignedRoles.includes(role)).length,
    }));
  }, [capabilities]);

  const recentlyUpdated = useMemo(() => {
    return [...capabilities]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 6);
  }, [capabilities]);

  const switchboardCapabilities = useMemo(() => capabilities.filter((item) => item.status !== 'ARCHIVED'), [capabilities]);

  // The switchboard hides ARCHIVED capabilities, so an empty column means one
  // of two different things -- nothing on file at all, or everything on file
  // has been archived -- and the way out is different for each.
  const switchboardEmptiedByArchive = switchboardCapabilities.length === 0 && capabilities.length > 0;

  const missingAssignments = useMemo(() => capabilities.filter((item) => item.assignedRoles.length === 0), [capabilities]);
  const pendingReview = useMemo(() => capabilities.filter((item) => item.reviewNeeded || item.status === 'DRAFT'), [capabilities]);
  const draftCapabilities = useMemo(() => capabilities.filter((item) => item.status === 'DRAFT'), [capabilities]);

  // An empty library table has two completely different causes and the old
  // screen showed the same nothing for both: a gym with no capabilities on
  // file, and a search that happens to match none of the ones it has. The
  // second is recoverable in one click, so the two states have to be told
  // apart before anything can offer that click.
  const libraryFiltersActive =
    searchQuery.trim() !== '' ||
    filterRole !== 'ALL' ||
    filterCategory !== 'ALL' ||
    filterStatus !== 'ALL' ||
    filterOwner !== 'ALL' ||
    filterVisibility !== 'ALL' ||
    filterAssignment !== 'all';

  function clearLibraryFilters() {
    setSearchQuery('');
    setFilterRole('ALL');
    setFilterCategory('ALL');
    setFilterStatus('ALL');
    setFilterOwner('ALL');
    setFilterVisibility('ALL');
    setFilterAssignment('all');
    logTrace('filter changed', 'All library filters cleared');
  }

  /* ---- the selection, and the filter moving under it ---------------------
     THE FOOTGUN: tick "select all" across thirty rows, narrow the filter to
     three, press a bulk button — and thirty rows change while three are on
     screen. Whichever number the button showed, one of the two numbers the
     administrator could see was a lie.

     THE RULE, stated once and implemented in bulkSelection.ts: a row that
     leaves the view leaves the selection. The count beside every button is
     always the count of rows that will change, and no bulk action can ever
     touch a record that is not on screen. Narrowing then widening does NOT
     bring the ticks back — the set is pruned, not merely filtered at render
     time, because a render-time filter shows the truth while narrowed and
     then quietly resurrects the hidden ticks, which is the original footgun
     wearing the fix's clothes. */
  const visibleIds = useMemo(() => filteredCapabilities.map((item) => item.id), [filteredCapabilities]);
  const visibleFingerprint = visibleIds.join(',');

  /* Adjusted DURING RENDER rather than in an effect, which is React's own
     pattern for "state that has to change when something it derives from
     changes" (useState § storing information from previous renders).

     Not a style preference -- an effect would prune one render LATE, so there
     would be a committed frame in which the filter has already narrowed to
     three rows while the tray still says thirty and the delete button still
     says thirty. That frame is precisely the lie this whole feature exists to
     prevent, and it is long enough to click. Adjusting here re-renders before
     anything is painted, so the count and the list are never out of step.

     The comparison is against the previous fingerprint rather than run
     unconditionally, because an unconditional store during render is an
     infinite loop. */
  const [lastVisible, setLastVisible] = useState(visibleFingerprint);
  if (lastVisible !== visibleFingerprint) {
    setLastVisible(visibleFingerprint);
    // pruneToVisible returns the SAME Set when nothing was dropped, so the
    // common case -- a filter change with nothing ticked -- stores an
    // identical value and React bails out of it.
    setSelection((current) => pruneToVisible(current, visibleIds));
  }

  const selectedIds = useMemo(
    () => filteredCapabilities.filter((item) => selection.has(item.id)).map((item) => item.id),
    [filteredCapabilities, selection],
  );
  const selectedCount = selectedIds.length;
  const headerSelectState = selectAllState(selection, visibleIds);

  function applyBulk(action: BulkAction) {
    const ids = selectedIds;
    if (ids.length === 0) {
      return;
    }

    // Taken BEFORE the change, and a copy of every row rather than the array
    // itself: the array is replaced by the setter below, but a shallow list of
    // the same objects would still be the same objects.
    const snapshot = capabilities.map((item) => ({ ...item }));
    const chosen = new Set(ids);
    const nowIso = new Date().toISOString();

    setCapabilities((current) => {
      if (action.kind === 'delete') {
        return current.filter((item) => !chosen.has(item.id));
      }

      return current.map((item) => {
        if (!chosen.has(item.id)) {
          return item;
        }

        if (action.kind === 'status') {
          return {
            ...item,
            status: action.status,
            // Same derivation single-row edits use, so a row changed in bulk
            // and a row changed alone end up in identical states.
            reviewNeeded: action.status === 'DRAFT' || item.assignedRoles.length === 0,
            updatedAt: nowIso,
          };
        }

        const assignedRoles = action.kind === 'assign'
          ? (item.assignedRoles.includes(action.role) ? item.assignedRoles : [...item.assignedRoles, action.role])
          : item.assignedRoles.filter((role) => role !== action.role);

        return {
          ...item,
          assignedRoles,
          reviewNeeded: item.status === 'DRAFT' || assignedRoles.length === 0,
          updatedAt: nowIso,
        };
      });
    });

    if (action.kind === 'delete' && editingCapabilityId !== null && chosen.has(editingCapabilityId)) {
      // The builder was holding a record that no longer exists.
      resetBuilder();
    }

    const label = describeBulkAction(action, ids.length);
    setUndoOffer({ label, snapshot });
    setSelection(EMPTY_SELECTION);
    setPendingBulk(null);
    logTrace('bulk action', label);
  }

  /** Destructive actions stop for a confirmation; reversible ones just run and offer the step back. */
  function requestBulk(action: BulkAction) {
    if (selectedCount === 0) {
      return;
    }
    if (isDestructive(action)) {
      setPendingBulk(action);
      return;
    }
    applyBulk(action);
  }

  function undoBulk() {
    if (!undoOffer) {
      return;
    }
    setCapabilities(undoOffer.snapshot);
    logTrace('bulk undone', `Reversed: ${undoOffer.label}`);
    setUndoOffer(null);
  }

  function updateCapability(id: number, updater: (source: Capability) => Capability) {
    // Any other edit invalidates the step back. The snapshot is the WHOLE
    // registry, so an undo taken after unrelated edits would silently revert
    // those too -- an undo that undoes more than it offered to is worse than
    // no undo. It is only ever the inverse of the action immediately before it.
    setUndoOffer(null);
    setCapabilities((current) =>
      current.map((capability) => (capability.id === id ? { ...updater(capability), updatedAt: new Date().toISOString() } : capability)),
    );
  }

  function setCapabilityStatus(id: number, nextStatus: CapabilityStatus) {
    updateCapability(id, (capability) => ({
      ...capability,
      status: nextStatus,
      reviewNeeded: nextStatus === 'DRAFT',
    }));
    logTrace('capability status changed', `Capability #${id} -> ${nextStatus}`);
  }

  function removeCapability(id: number) {
    setUndoOffer(null); // see updateCapability
    setCapabilities((current) => current.filter((capability) => capability.id !== id));
    if (editingCapabilityId === id) {
      resetBuilder();
    }
    logTrace('capability archived', `Capability #${id} removed from local console`);
  }

  function toggleCapabilityRole(id: number, role: RoleName) {
    updateCapability(id, (capability) => {
      const roleExists = capability.assignedRoles.includes(role);
      const nextRoles = roleExists ? capability.assignedRoles.filter((item) => item !== role) : [...capability.assignedRoles, role];
      return {
        ...capability,
        assignedRoles: nextRoles,
        reviewNeeded: capability.status === 'DRAFT' || nextRoles.length === 0,
      };
    });
    logTrace('capability assigned', `Capability #${id} role toggled: ${role}`);
  }

  function toggleGymCapabilityAccess(capabilityId: string) {
    setGymCapabilityAccess((current) => ({
      ...current,
      [capabilityId]: !current[capabilityId],
    }));
    logTrace('gym capability toggled', `${capabilityId} -> ${gymCapabilityAccess[capabilityId] ? 'OFF' : 'ON'}`);
  }

  function exportCapabilities() {
    const payload = {
      version: '2.0.0-admin-export',
      generatedAt: new Date().toISOString(),
      count: capabilities.length,
      capabilities,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'ppbf-capabilities-export.json';
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function resetBuilder() {
    setEditingCapabilityId(null);
    setBuilderName('');
    setBuilderCapabilityId('');
    setBuilderCategory('Core Platform');
    setBuilderDescription('');
    setBuilderPrimaryRole('Admin');
    setBuilderSecondaryRoles([]);
    setBuilderStatus('DRAFT');
    setBuilderVisibility('Role-Bound');
    setBuilderOwner('Operations');
    setBuilderDependencies('');
    setBuilderNotes('');
  }

  function beginEdit(capability: Capability) {
    setEditingCapabilityId(capability.id);
    setBuilderName(capability.name);
    setBuilderCapabilityId(capability.capabilityId);
    setBuilderCategory(capability.group);
    setBuilderDescription(capability.description);
    setBuilderPrimaryRole(capability.assignedRoles[0] ?? 'Admin');
    setBuilderSecondaryRoles(capability.assignedRoles.slice(1));
    setBuilderStatus(capability.status);
    setBuilderVisibility(capability.visibility);
    setBuilderOwner(capability.owner);
    setBuilderDependencies(capability.dependencies);
    setBuilderNotes(capability.notes);
    setActiveTab('builder');
    logTrace('capability edited', `Editing ${capability.capabilityId} - ${capability.name}`);
  }

  function toggleSecondaryRole(role: RoleName) {
    setBuilderSecondaryRoles((current) =>
      current.includes(role) ? current.filter((item) => item !== role) : [...current, role],
    );
  }

  function saveCapability() {
    if (!builderName.trim() || !builderCategory.trim()) {
      return;
    }

    const allRoles = [builderPrimaryRole, ...builderSecondaryRoles.filter((role) => role !== builderPrimaryRole)];

    if (editingCapabilityId !== null) {
      updateCapability(editingCapabilityId, (capability) => ({
        ...capability,
        capabilityId: builderCapabilityId.trim() || capability.capabilityId,
        name: builderName.trim(),
        group: builderCategory.trim(),
        description: builderDescription.trim() || capability.description,
        assignedRoles: allRoles,
        status: builderStatus,
        visibility: builderVisibility,
        owner: builderOwner.trim() || capability.owner,
        dependencies: builderDependencies.trim(),
        notes: builderNotes.trim(),
        reviewNeeded: builderStatus === 'DRAFT' || allRoles.length === 0,
      }));
      logTrace('capability edited', `Saved edits for capability #${editingCapabilityId}`);
    } else {
      const nextId = capabilities.length > 0 ? Math.max(...capabilities.map((item) => item.id)) + 1 : 1;
      const nowIso = new Date().toISOString();
      const nextCapability: Capability = {
        id: nextId,
        capabilityId: builderCapabilityId.trim() || `CAP-${String(nextId).padStart(3, '0')}`,
        name: builderName.trim(),
        group: builderCategory.trim(),
        status: builderStatus,
        visibility: builderVisibility,
        owner: builderOwner.trim() || 'Operations',
        assignedRoles: allRoles,
        description: builderDescription.trim() || `${builderName.trim()} capability description pending detail.`,
        dependencies: builderDependencies.trim(),
        notes: builderNotes.trim(),
        reviewNeeded: builderStatus === 'DRAFT' || allRoles.length === 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setUndoOffer(null); // see updateCapability
      setCapabilities((current) => [nextCapability, ...current]);
      logTrace('capability created', `Created ${nextCapability.capabilityId} - ${nextCapability.name}`);
    }

    resetBuilder();
  }

  function openSection(section: { id: TabKey; label: string }) {
    setActiveTab(section.id);
    logTrace('tab changed', section.label);
  }

  // What lies on top of each pile. Until the registry is read there is no number to give, and none is made up.
  const onPile: Record<TabKey, string> = registryUnread
    ? { overview: '', library: capabilityStoreError ? 'Could not be read' : '', matrix: '', builder: '', revenue: '' }
    : {
        overview: `${dashboardCounts.active} active`,
        library: `${dashboardCounts.total} on file`,
        matrix: `${dashboardCounts.unassigned} with no role`,
        builder: `${dashboardCounts.draft} in draft`,
        revenue: '',
      };
  const sheet = 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]';
  const brightSheet = 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]';
  const switchClass = (on: boolean) =>
    desk
      ? s.lever
      : `disabled:opacity-50 inline-flex min-h-[44px] items-center rounded-full border px-4 text-[length:var(--t-xs)] font-bold uppercase tracking-[0.12em] transition ${
          on
            ? 'border-[color:var(--brass-700)] bg-[var(--accent-strong)] text-[color:var(--accent-ink)]'
            : 'border-[var(--hide-700)] bg-[var(--hide-900)] text-[color:var(--bone-300)] hover:border-[color:var(--brass-700)]'
        }`;
  // A role somebody can be given: a chip, pressed in when it is theirs. The words and marks on it are the page's.
  const chipClass = (on: boolean, size: string) =>
    desk
      ? s.chip
      : `${size} ${
          on
            ? 'border-[color:var(--brass-700)] bg-[var(--accent-strong)] text-[color:var(--accent-ink)]'
            : 'border-[color:var(--hide-700)] bg-[var(--hide-900)] text-[color:var(--bone-300)]'
        }`;
  const chips = { className: desk ? s.chips : 'flex flex-wrap gap-2', 'data-own': desk ? '' : undefined };
  const circuit = desk ? s.circuit : 'flex items-center justify-between gap-3 border border-[var(--hide-700)] bg-[var(--hide-900)] px-4 py-3';

  return (
    <>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <header className={desk ? s.top : 'relative border-b-4 border-[color:var(--brass-700)] bg-[var(--hide-900)] px-6 py-4'}>
          {/* The desk lamp. .lamp draws the shade and the pool under it -- the
              office's own fixture, unused anywhere in the app until now. */}
          {desk ? null : <span className="lamp" aria-hidden="true" style={{ left: '50%', translate: '-50% 0' }} />}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              {/* "AUTHORITY CONSOLE" is the After Hours room's word for itself,
                  in a hand-rolled mono class rather than the shared eyebrow.
                  This is a desk, and .t-eyebrow is the label voice every other
                  office surface uses -- /admin/customize included. */}
              <p className="t-eyebrow">{gym ? `${gym.shortName} ADMIN DESK` : 'ADMIN DESK'}</p>
              <h1 className="mt-2 font-display text-[length:var(--t-xl)] font-black tracking-tight text-[color:var(--bone-100)]">Capabilities</h1>
              <p className="mt-2 max-w-4xl text-[length:var(--t-sm)] leading-7 text-[color:var(--bone-300)]">
                A record of what this gym can do, who gets to do it, and what is still on the bench.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              {/*
                The SHADOW button (-> /admin/shadow) and the chat launcher used
                to open this row. Operations V1 (2026-08-21) takes them off the
                default header: this desk's job is capabilities and people, and
                the night room keeps its own door in the corridor and the card
                catalog (buildingMap.ts lists /admin/shadow under ADMIN_GATE),
                so it stays one search away and fully reachable by URL. The
                overview tab keeps its own chat launcher.
              */}
              {canManagePeople && (
                <Link
                  href="/admin/people"
                  className="btn"
                >
                  Gym Office
                </Link>
              )}
              {/*
                AS10-2b (lane AS-10; app scrub OFF-05; plan #2018 Q4 A, Q19 A): the
                rest of this row moved to Gym Office, grouped by the admin's job
                sections, then Video Analysis (was VIDEO UPLOAD), Drill Library, Waivers & Consent and
                System in one row (they sit in no section). Gym Setup was already
                on Gym Office's header. Gym Office (was PEOPLE) stays as this page's
                way back, and Export JSON exports this page.
              */}
              <button
                type="button"
                onClick={exportCapabilities}
                className={desk ? 'btn btn--ghost' : 'inline-flex h-11 items-center border border-[color:var(--brass-700)] bg-[var(--hide-950)] px-4 text-[length:var(--t-sm)] font-bold text-[color:var(--brass-300)] transition hover:border-[color:var(--brass-300)]'}
              >
                EXPORT JSON
              </button>
            </div>
          </div>
        </header>

        <section className={desk ? s.word : 'border-b border-[color:var(--hide-600)] bg-[var(--hide-900)] px-6 py-3 text-[length:var(--t-sm)] text-[color:var(--bone-400)]'}>
          Capability, role assignment, and gym feature changes are saved to your organization&apos;s record as you make them. Jason approval is still required for platform-wide changes.
        </section>

        {registryUnread && !capabilityStoreError && (
          <p role="status" className={desk ? `t-body ${s.word}` : 't-body px-6 py-3'}>
            Loading the capability registry. Editing opens when it has loaded.
          </p>
        )}

        {(capabilityStoreError || gymCapabilityStoreError) && (
          <section role="alert" className={desk ? `alert ${s.refused}` : 'border-b border-[color:var(--brass-700)] bg-[var(--rust-900)] px-6 py-3 text-[length:var(--t-sm)] text-[var(--restricted-ink)]'}>
            {capabilityStoreError && <p>{capabilityStoreError}</p>}
            {gymCapabilityStoreError && <p className={capabilityStoreError ? 'mt-1' : undefined}>{gymCapabilityStoreError}</p>}
          </section>
        )}

        <div className={desk ? s.desk : 'mx-auto max-w-[1500px] space-y-8 px-6 py-8'} data-wide={activeTab === 'matrix' || activeTab === 'revenue' ? '' : undefined}>
          <section className={desk ? s.tape : 'grid gap-3 sm:grid-cols-2 lg:grid-cols-6'} data-own={desk ? '' : undefined} data-paper={desk ? '' : undefined}>
            {[
              { label: 'TOTAL CAPABILITIES', value: dashboardCounts.total },
              { label: 'ACTIVE', value: dashboardCounts.active },
              { label: 'DRAFT', value: dashboardCounts.draft },
              { label: 'ASSIGNED', value: dashboardCounts.assigned },
              { label: 'UNASSIGNED', value: dashboardCounts.unassigned },
              { label: 'ARCHIVED', value: dashboardCounts.archived },
            ].map((card) => (
              <article key={card.label} className={desk ? undefined : 'stat'}>
                <p className={desk ? undefined : 'stat-label'}>{card.label}</p>
                <p className={desk ? undefined : 'stat-val'}>{desk && registryUnread ? '—' : card.value}</p>
              </article>
            ))}
          </section>

          {/*
            The active tab used to be signalled by background colour alone, and
            in a five-tab row of near-identical chips that is not enough to hold
            a place: administrators kept losing track of which surface they were
            on. Three signals now carry it instead of one -- the brass ground,
            a 4px --brass-700 rule under the active tab, and a two-step jump in
            text brightness (--bone-400 resting, full --accent-ink active). Law
            3: never let a single channel carry the whole message.

            Every tab reserves the same 4px bottom border so the row does not
            shift by three pixels as the selection moves; the resting tabs just
            draw theirs in --hide-700, where it disappears into the panel.

            Sizing follows Law 5 rather than the 44px the row inherited: --tap
            (55px) targets and --t-md (19.1px) labels, which is also what makes
            the selection legible from across a desk.
          */}
          <section
            aria-label="Capability room sections"
            className={desk ? s.piles : 'flex flex-wrap gap-[var(--s2)] border border-[color:var(--hide-700)] bg-[var(--hide-950)] p-[var(--s2)]'}
            data-own={desk ? '' : undefined}
          >
            {SECTIONS.map((tab) => {
              const isActiveTab = activeTab === tab.id;
              if (desk) {
                return (
                  <button
                    key={tab.id}
                    type="button"
                    className={s.pile}
                    aria-current={isActiveTab ? 'true' : undefined}
                    aria-labelledby={`pile-${tab.id}`}
                    aria-describedby={onPile[tab.id] ? `pile-${tab.id}-count` : undefined}
                    onClick={() => openSection(tab)}
                  >
                    <span id={`pile-${tab.id}`}>{tab.label}</span>
                    <span id={`pile-${tab.id}-count`}>{onPile[tab.id]}</span>
                    {isActiveTab ? <span aria-hidden="true">Open</span> : null}
                  </button>
                );
              }
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={isActiveTab ? 'true' : undefined}
                  onClick={() => openSection(tab)}
                  className={`inline-flex min-h-[var(--tap)] items-center border border-b-4 px-[var(--s5)] text-[length:var(--t-md)] font-bold tracking-[0.03em] transition-colors duration-[var(--m-base)] ease-[var(--e-stamp)] ${
                    isActiveTab
                      ? 'border-[color:var(--brass-700)] bg-[var(--accent-strong)] text-[color:var(--accent-ink)]'
                      : 'border-[color:var(--hide-700)] bg-[var(--hide-900)] text-[color:var(--bone-400)] hover:border-[color:var(--brass-700)] hover:text-[color:var(--bone-100)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </section>

          {activeTab === 'overview' && (
            <section className={desk ? s.overview : 'grid gap-6'}>
              <article className={desk ? `mat-leather ${s.chat}` : brightSheet}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    {/* OFF-12 (lane U1): this card promised "the full tutorial
                        center", but its button opens SHADOW chat. It says so. */}
                    <h2 className="text-[length:var(--t-lg)] font-bold text-[color:var(--bone-100)]">SHADOW Chat</h2>
                    <p className="t-body mt-[var(--s3)]">
                      Questions about a screen? Open SHADOW Chat with this button.
                    </p>
                  </div>
                  <ShadowChatButton context="Admin Overview" />
                </div>
              </article>

              <article className={desk ? s.running : sheet}>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>How the House Is Running</h2>
                <div className={desk ? s.pair : 'mt-4 grid gap-4 lg:grid-cols-2'}>
                  <div className={desk ? 'mat-paper' : 'space-y-3'}>
                    <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>Last Touched</h3>
                    {recentlyUpdated.length === 0 ? (
                      <div className="empty border border-[var(--hide-700)] bg-[var(--hide-900)]">
                        <div className="empty-glyph" aria-hidden="true">⌾</div>
                        <div className="empty-title">Nothing on the board yet</div>
                        <p className="empty-msg mx-auto">
                          Capabilities land here the moment somebody creates or edits one.
                        </p>
                        <div className="empty-action">
                          <button type="button" onClick={() => setActiveTab('builder')} className="btn btn--ghost">
                            OPEN THE BUILDER
                          </button>
                        </div>
                      </div>
                    ) : (
                      recentlyUpdated.map((capability) => (
                        <div key={capability.id} className={desk ? s.line : 'border border-[var(--hide-700)] bg-[var(--hide-900)] px-4 py-3'}>
                          <p className="t-command">{capability.capabilityId} - {capability.name}</p>
                          <p className="t-muted">{capability.group} • {capability.status}</p>
                        </div>
                      ))
                    )}
                  </div>

                  <div className={desk ? 'mat-paper' : 'space-y-3'}>
                    <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>Who Sees What</h3>
                    {roleExposureSnapshot.map((item) => (
                      <div key={item.role} className={desk ? s.line : 'flex items-center justify-between border border-[var(--hide-700)] bg-[var(--hide-900)] px-4 py-3'}>
                        <p className="text-[length:var(--t-sm)] text-[color:var(--bone-100)]">{item.role}</p>
                        <p className="text-[length:var(--t-sm)] font-bold text-[color:var(--brass-300)]">{desk && registryUnread ? '—' : item.count}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </article>

              <article className={desk ? s.needs : sheet}>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>What Still Needs Work</h2>
                <div className={desk ? s.spikes : 'mt-4 grid gap-4 md:grid-cols-3'} data-own={desk ? '' : undefined}>
                  <div data-paper={desk ? '' : undefined} className={desk ? undefined : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
                    <p className="t-command">Nobody Assigned</p>
                    <p className="t-command--brass mt-[var(--s3)] t-command">{desk && registryUnread ? '—' : missingAssignments.length}</p>
                  </div>
                  <div data-paper={desk ? '' : undefined} className={desk ? undefined : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
                    <p className="t-command">Waiting On Review</p>
                    <p className="t-command--brass mt-[var(--s3)] t-command">{desk && registryUnread ? '—' : pendingReview.length}</p>
                  </div>
                  <div data-paper={desk ? '' : undefined} className={desk ? undefined : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
                    <p className="t-command">Still In Draft</p>
                    <p className="t-command--brass mt-[var(--s3)] t-command">{desk && registryUnread ? '—' : draftCapabilities.length}</p>
                  </div>
                </div>
              </article>

              <article className={desk ? `mat-leather ${s.owed}` : brightSheet}>
                {/*
                  This panel used to lead with
                  "PLANNED | FRONT-END PLACEHOLDER | NOT YET AUTOMATED | BACKEND REQUIRED",
                  which is a build-status field pasted onto a live console. The
                  honesty behind it is the point and it stays -- these screens
                  open but nothing behind them runs on its own yet -- it just
                  says so the way the rest of the platform says it: one brass
                  stamp, then a sentence a person can act on.
                */}
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Surfaces We Still Owe You</h2>
                <p className="mt-[var(--s3)]">
                  <span className="stamp stamp--brass stamp--flat">Planned — Not Yet Implemented</span>
                </p>
                <p className="t-body mt-[var(--s3)]">
                  These screens open, but nothing behind them runs on its own yet — no automation, no
                  backend. The buttons below take you to each surface exactly as it stands today.
                </p>
                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <Link href="/" className="btn btn--ghost">
                    Edit Public Page Surface
                  </Link>
                  {/* OFF-12 (lane U1): two links left this card. "Manage Login
                      Announcements" went to /login, which sends a signed-in
                      admin home, and no announcement shows on the sign-in
                      page (AnnouncementBanner has no such placement). The
                      Compliance Center link is above; what is still owed is
                      its automated monitoring, said in a line below. */}
                </div>
                <p className="t-body mt-[var(--s3)]">
                  Automated publication workflow: not built yet. There is no screen for it.
                </p>
                <p className="t-body mt-[var(--s3)]">
                  Automated compliance monitoring: not built yet. Violations are filed by hand from Video Analysis; the Compliance Center is where they are reviewed and closed.
                </p>
              </article>

              <article className={desk ? s.fusebox : brightSheet} data-own={desk ? '' : undefined}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>The Switchboard</h2>
                    {/* RECORD ONLY (lane L31, Overwatch Q2 A: "label the switchboard
                        'record only'. Nothing on a screen may claim to do what
                        it doesn't"). These switches save to
                        admin_capability_registry and admin_gym_capability_access,
                        and no feature reads either: switching one off turns
                        nothing off. */}
                    <p className={desk ? s.record : 't-eyebrow mt-[var(--s2)]'}>Record Only</p>
                    <p className="t-body mt-[var(--s3)]">
                      Mark which capabilities are live, and which ones gym admins may mark, so the record shows
                      it. These switches are a record only: no feature reads them, and switching one off does not
                      turn that feature off.
                    </p>
                  </div>
                </div>

                <div className={desk ? s.pair : 'mt-5 grid gap-4 lg:grid-cols-2'}>
                  <div className="space-y-3">
                    <p className="t-eyebrow">Platform Switches</p>
                    {switchboardCapabilities.length === 0 && (
                      <div className="empty border border-[var(--hide-700)] bg-[var(--hide-900)]">
                        <div className="empty-glyph" aria-hidden="true">⌾</div>
                        <div className="empty-title">
                          {switchboardEmptiedByArchive ? 'Every capability is archived' : 'No switches on the board'}
                        </div>
                        <p className="empty-msg mx-auto">
                          {switchboardEmptiedByArchive
                            ? 'Archived capabilities are off the switchboard by design. Set one back to Draft or Active in the Capability Library and its switch comes back.'
                            : 'Nothing is on file for this gym yet. Build the first capability and its switch shows up right here.'}
                        </p>
                        <div className="empty-action">
                          <button
                            type="button"
                            onClick={() => setActiveTab(switchboardEmptiedByArchive ? 'library' : 'builder')}
                            className={desk ? s.lever : 'btn btn--ghost'}
                          >
                            {switchboardEmptiedByArchive ? 'OPEN THE LIBRARY' : 'OPEN THE BUILDER'}
                          </button>
                        </div>
                      </div>
                    )}
                    {switchboardCapabilities.map((capability) => {
                      const isOn = capability.status === 'ACTIVE';
                      return (
                        <div key={capability.id} className={circuit}>
                          <div>
                            <p className="t-command">{capability.capabilityId} - {capability.name}</p>
                            <p className="text-[length:var(--t-xs)] text-[var(--bone-400)]">{capability.group} • {capability.status}</p>
                          </div>
                          <button
                            type="button"
                            disabled={registryUnread}
                            onClick={() => setCapabilityStatus(capability.id, isOn ? 'BLOCKED' : 'ACTIVE')}
                            className={switchClass(isOn)}
                            data-on={desk && isOn && !registryUnread ? '' : undefined}
                          >
                            {isOn ? 'On' : 'Off'}
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-3">
                    <p className="t-eyebrow">What The Record Says Gym Admins May Mark</p>
                    <p className="text-[length:var(--t-sm)] leading-6 text-[var(--bone-400)]">
                      Record whether a gym admin may mark the same capability inside their organization.
                    </p>
                    {switchboardCapabilities.length === 0 && (
                      <div className="empty border border-[var(--hide-700)] bg-[var(--hide-900)]">
                        <div className="empty-glyph" aria-hidden="true">⌾</div>
                        <div className="empty-title">Nothing to hand over yet</div>
                        <p className="empty-msg mx-auto">
                          {switchboardEmptiedByArchive
                            ? 'There is no live capability to record. Bring one back from Archived and it can be marked again.'
                            : 'Once this gym has a capability on file, you can record here whether its admins may mark it.'}
                        </p>
                      </div>
                    )}
                    {switchboardCapabilities.map((capability) => {
                      const allowed = !!gymCapabilityAccess[capability.capabilityId];
                      // Until the gym's access has been read, an absent entry is
                      // not "not allowed": say what is unknown, and refuse a flip
                      // the autosave would not keep.
                      const accessUnread = !gymCapabilityHydrated;
                      return (
                        <div key={capability.capabilityId} className={circuit}>
                          <div>
                            <p className="t-command">{capability.capabilityId}</p>
                            <p className="text-[length:var(--t-xs)] text-[var(--bone-400)]">
                              {accessUnread
                                ? gymCapabilityStoreError
                                  ? 'Gym admin access could not be read.'
                                  : 'Reading gym admin access...'
                                : `Recorded as ${allowed ? 'one gym admins may mark' : 'not marked for gym admins'}.`}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleGymCapabilityAccess(capability.capabilityId)}
                            // The rows come from the registry: until it is read they are
                            // placeholders, and a mark would be saved under their IDs.
                            disabled={accessUnread || registryUnread}
                            className={switchClass(allowed && !accessUnread)}
                            data-on={desk && allowed && !accessUnread && !registryUnread ? '' : undefined}
                          >
                            {accessUnread ? 'Unknown' : allowed ? 'Marked' : 'Not Marked'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </article>
            </section>
          )}

          {activeTab === 'library' && (
            <section className="space-y-5">
              <article className={desk ? `mat-leather ${s.sheet}` : sheet}>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Capability Library</h2>
                <div className="mt-4 grid gap-3 lg:grid-cols-3">
                  <input
                    value={searchQuery}
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      logTrace('capability searched', event.target.value || '(cleared)');
                    }}
                    placeholder="SEARCH CAPABILITIES"
                    className="input"
                  />

                  <select
                    value={filterRole}
                    onChange={(event) => {
                      setFilterRole(event.target.value as 'ALL' | RoleName);
                      logTrace('filter changed', `Role: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    <option value="ALL">Role: ALL</option>
                    {ROLE_OPTIONS.map((role) => (
                      <option key={role} value={role}>
                        Role: {role}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterCategory}
                    onChange={(event) => {
                      setFilterCategory(event.target.value);
                      logTrace('filter changed', `Category: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    {categoryOptions.map((category) => (
                      <option key={category} value={category}>
                        Category: {category}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterStatus}
                    onChange={(event) => {
                      setFilterStatus(event.target.value as 'ALL' | CapabilityStatus);
                      logTrace('filter changed', `Status: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    <option value="ALL">Status: ALL</option>
                    <option value="DRAFT">Status: DRAFT</option>
                    <option value="ACTIVE">Status: ACTIVE</option>
                    <option value="BLOCKED">Status: BLOCKED</option>
                    <option value="ARCHIVED">Status: ARCHIVED</option>
                  </select>

                  <select
                    value={filterOwner}
                    onChange={(event) => {
                      setFilterOwner(event.target.value);
                      logTrace('filter changed', `Owner: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    {ownerOptions.map((owner) => (
                      <option key={owner} value={owner}>
                        Owner: {owner}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterVisibility}
                    onChange={(event) => {
                      setFilterVisibility(event.target.value as 'ALL' | CapabilityVisibility);
                      logTrace('filter changed', `Visibility: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    <option value="ALL">Visibility: ALL</option>
                    <option value="Internal">Visibility: Internal</option>
                    <option value="Role-Bound">Visibility: Role-Bound</option>
                    <option value="Public Placeholder">Visibility: Public Placeholder</option>
                  </select>

                  <select
                    value={filterAssignment}
                    onChange={(event) => {
                      setFilterAssignment(event.target.value as AssignmentFilter);
                      logTrace('filter changed', `Assignment: ${event.target.value}`);
                    }}
                    className="input"
                  >
                    <option value="all">Assigned/Unassigned: ALL</option>
                    <option value="assigned">Assigned only</option>
                    <option value="unassigned">Unassigned only</option>
                  </select>
                </div>

                <div className="mt-[var(--s4)] flex flex-wrap items-center justify-between gap-[var(--s4)]">
                  <p className="t-muted">
                    Showing {filteredCapabilities.length} of {capabilities.length} on file.
                    {selectedCount > 0 && ` ${describeCount(selectedCount)} selected.`}
                  </p>
                  {libraryFiltersActive && (
                    <button type="button" onClick={clearLibraryFilters} className="btn btn--ghost">
                      CLEAR ALL FILTERS
                    </button>
                  )}
                </div>
              </article>

              {/* The step back, offered after a bulk action and only then. It
                  is a lever from the design system's UNDO/REDO section rather
                  than a toast: a toast that carries the only way to reverse
                  thirty deletions is a five-second window on the most
                  consequential control on the screen. */}
              {undoOffer && (
                <article
                  className="mat-leather flex flex-wrap items-center justify-between gap-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]"
                  role="status"
                >
                  <div>
                    <p className="text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]">
                      Done: {undoOffer.label}.
                    </p>
                    <p className="t-muted mt-[var(--s2)]">
                      Undo puts the registry back exactly as it was a moment ago. It is held on this
                      screen only — leaving or reloading ends the offer, and any other edit replaces it.
                    </p>
                  </div>
                  <div className="undo-redo-group">
                    <button type="button" onClick={undoBulk} className="btn--lever">
                      UNDO
                    </button>
                    <button type="button" onClick={() => setUndoOffer(null)} className="btn btn--ghost">
                      KEEP IT
                    </button>
                  </div>
                </article>
              )}

              {/* The confirmation for a delete. Law 7 -- a demand for
                  confirmation is a stamp, not a dialog: it sits in the flow
                  and waits. Deliberately NOT an overlay with a backdrop,
                  because a backdrop that closes on a stray click is a
                  destructive confirmation you can dismiss by accident, and the
                  two buttons below are the only two ways out. */}
              {pendingBulk && (
                <article
                  ref={bulkDeleteRef}
                  className="pickconfirm"
                  role="alertdialog"
                  aria-modal="true"
                  aria-label="Confirm a deletion"
                >
                  <h3 className="pickconfirm-title">
                    Delete {describeCount(selectedCount)} from the registry?
                  </h3>
                  <p className="pickconfirm-body">
                    <strong>This one does not come back.</strong> Archiving keeps a capability on file
                    and out of the way; deleting takes it off the registry, and once this screen is
                    closed there is nothing left to restore it from. If you only want it out of sight,
                    cancel and use SET ARCHIVED instead.
                  </p>
                  <p className="pickconfirm-body">
                    {selectedCount === 1 ? 'The record going:' : `All ${selectedCount} records going:`}
                  </p>
                  <ul className="pickconfirm-list">
                    {filteredCapabilities
                      .filter((item) => selection.has(item.id))
                      .slice(0, 8)
                      .map((item) => (
                        <li key={item.id}>
                          {item.capabilityId} — {item.name}
                        </li>
                      ))}
                    {selectedCount > 8 && <li>…and {selectedCount - 8} more</li>}
                  </ul>
                  <div className="pickconfirm-actions">
                    {/* Cancel first in the DOM, so the first thing a keyboard
                        user reaches for -- and the first thing a screen reader
                        announces after the warning -- is the way out. */}
                    <button type="button" onClick={() => setPendingBulk(null)} className="btn">
                      CANCEL
                    </button>
                    <button
                      type="button"
                      onClick={() => applyBulk(pendingBulk)}
                      className="btn btn--danger"
                    >
                      YES, DELETE {describeCount(selectedCount).toUpperCase()}
                    </button>
                  </div>
                </article>
              )}

              {/* The tray. Sticky, because a count that has scrolled off screen
                  is how the wrong number gets confirmed. It appears only when
                  something is selected -- a permanent tray of disabled bulk
                  buttons is furniture. */}
              {selectedCount > 0 && (
                <div className="picktray">
                  <span className="picktray-count">{describeCount(selectedCount)} selected</span>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'status', status: 'ACTIVE' })}
                    className="btn btn--ghost"
                  >
                    SET ACTIVE
                  </button>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'status', status: 'DRAFT' })}
                    className="btn btn--ghost"
                  >
                    SET DRAFT
                  </button>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'status', status: 'BLOCKED' })}
                    className="btn btn--ghost"
                  >
                    SET BLOCKED
                  </button>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'status', status: 'ARCHIVED' })}
                    className="btn btn--ghost"
                  >
                    SET ARCHIVED
                  </button>

                  <label className="flex items-center gap-[var(--s2)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                    <span className="sr-only">Role for the two buttons beside this</span>
                    <select
                      value={bulkRole}
                      onChange={(event) => setBulkRole(event.target.value as RoleName)}
                      className="input"
                      aria-label="Role to give or take away in bulk"
                    >
                      {ROLE_OPTIONS.map((role) => (
                        <option key={role} value={role}>{role}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'assign', role: bulkRole })}
                    className="btn btn--ghost"
                  >
                    GIVE TO {bulkRole.toUpperCase()}
                  </button>
                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'unassign', role: bulkRole })}
                    className="btn btn--ghost"
                  >
                    TAKE FROM {bulkRole.toUpperCase()}
                  </button>

                  <button
                    type="button"
                    onClick={() => requestBulk({ kind: 'delete' })}
                    className="btn btn--danger"
                  >
                    DELETE {describeCount(selectedCount).toUpperCase()}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelection(EMPTY_SELECTION)}
                    className="btn btn--ghost"
                  >
                    CLEAR SELECTION
                  </button>
                </div>
              )}

              {/*
                Both the phone list and the desk table used to render an empty
                container and nothing else, which reads as missing data rather
                than a filtered result. They are swapped for a single empty
                panel rather than one per breakpoint: both containers are in the
                DOM at every width (one is hidden by a media query), so a panel
                inside each would announce the same message twice to a screen
                reader.
              */}
              {filteredCapabilities.length === 0 ? (
                <article className="empty border border-[color:var(--hide-700)] bg-[var(--hide-900)]">
                  {libraryFiltersActive ? (
                    <>
                      <div className="empty-glyph" aria-hidden="true">⊘</div>
                      <div className="empty-title">No capability matches those filters</div>
                      <p className="empty-msg mx-auto">
                        {capabilities.length === 1
                          ? 'The one capability on file does not match the search and filters you have set.'
                          : `All ${capabilities.length} capabilities on file are still here — none of them match the search and filters you have set.`}
                      </p>
                      <div className="empty-action">
                        <button type="button" onClick={clearLibraryFilters} className="btn">
                          CLEAR ALL FILTERS
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="empty-glyph" aria-hidden="true">⌾</div>
                      <div className="empty-title">The library is empty</div>
                      <p className="empty-msg mx-auto">
                        This gym has no capabilities on file yet. Build the first one and it takes its place
                        on this shelf.
                      </p>
                      <div className="empty-action">
                        <button type="button" onClick={() => setActiveTab('builder')} className="btn">
                          OPEN THE BUILDER
                        </button>
                      </div>
                    </>
                  )}
                </article>
              ) : (
              <article className={desk ? s.cabinet : 'border border-[color:var(--hide-700)] bg-[var(--hide-900)] p-0'}>
                {/* ONE select-all control, above both renderings rather than
                    one per breakpoint. Both containers are in the DOM at every
                    width (a media query hides one), so a control inside each
                    would put two checkboxes with the same accessible name in
                    the tree and announce the list twice -- the same reason the
                    empty panel above is shared. */}
                <div className={desk ? s.rail : 'flex flex-wrap items-center gap-[var(--s4)] border-b border-[color:var(--hide-700)] px-4 py-3'}>
                  <label className="flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--bone-200)]">
                    <input
                      type="checkbox"
                      className="h-5 w-5 accent-[var(--brass-500)]"
                      checked={headerSelectState === 'all'}
                      /* Indeterminate is not an attribute -- it is a DOM
                         property, so it has to be set on the node. An
                         unchecked box beside "4 selected" reads as a bug and a
                         checked one is a lie; this is the only honest third
                         state. */
                      ref={(node) => {
                        if (node) node.indeterminate = headerSelectState === 'some';
                      }}
                      disabled={registryUnread}
                      onChange={() => setSelection((current) => nextSelectAll(current, visibleIds))}
                      aria-label={`Select all ${describeCount(filteredCapabilities.length)} shown`}
                    />
                    <span>
                      {headerSelectState === 'all' ? 'Deselect all shown' : 'Select all shown'}
                      {' '}
                      <span className="t-muted">({filteredCapabilities.length})</span>
                    </span>
                  </label>
                  {selectedCount > 0 && (
                    <p className="t-muted">
                      {describeCount(selectedCount)} selected. Selecting is scoped to what the filters
                      show — change a filter and anything that leaves the list leaves the selection, so
                      a bulk action can never reach a record you cannot see.
                    </p>
                  )}
                </div>

                {/* In the new look these are the cards in the drawer, at every width, and there is no table: a card says
                    and offers everything a row does (officeDeskNewLook.test.tsx holds them side by side). */}
                <div className={desk ? s.drawer : 'divide-y divide-[var(--hide-700)] lg:hidden'}>
                  {filteredCapabilities.map((capability) => {
                    const expanded = expandedCapabilityId === capability.id;
                    const assignmentFocused = assignmentFocusId === capability.id;
                    const picked = selection.has(capability.id);
                    return (
                      <div
                        key={capability.id}
                        className={desk ? s.card : `pickrow space-y-3 px-4 py-4${picked ? ' pickrow--picked' : ''}`}
                        data-paper={desk ? '' : undefined}
                        data-picked={desk && picked ? '' : undefined}
                      >
                        <label className="flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                          <input
                            type="checkbox"
                            className="h-5 w-5 accent-[var(--brass-500)]"
                            checked={picked}
                            disabled={registryUnread}
                            onChange={() => setSelection((current) => toggleSelected(current, capability.id))}
                            aria-label={`Select ${capability.capabilityId} ${capability.name}`}
                          />
                          <span>{picked ? 'Selected' : 'Select'}</span>
                        </label>
                        <div className="space-y-2">
                          <p className="text-[length:var(--t-xs)] font-mono uppercase tracking-[0.1em] text-[color:var(--brass-300)]">{capability.capabilityId}</p>
                          <h3 className="t-command" style={desk ? undefined : { fontSize: 'var(--t-md)' }}>{capability.name}</h3>
                          <p className="t-muted">Last updated: {formatDateLabel(capability.updatedAt)}</p>
                          <p className="t-body">Category: {capability.group}</p>
                          <p className="t-body">Roles: {capability.assignedRoles.length > 0 ? capability.assignedRoles.join(', ') : 'Unassigned'}</p>
                          <p className="t-body">Status: {capability.status} | Visibility: {capability.visibility}</p>
                          <p className="t-body">Owner: {capability.owner}</p>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedCapabilityId(expanded ? null : capability.id);
                              logTrace('capability viewed', capability.capabilityId);
                            }}
                            className="btn btn--ghost"
                          >
                            VIEW
                          </button>
                          <button
                            type="button"
                            disabled={registryUnread}
                            onClick={() => beginEdit(capability)}
                            className="btn btn--ghost"
                          >
                            EDIT
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedCapabilityId(capability.id);
                              setAssignmentFocusId(capability.id);
                              logTrace('capability assigned', `Open assignment panel for ${capability.capabilityId}`);
                            }}
                            className="btn btn--ghost"
                          >
                            ASSIGN
                          </button>
                          <button
                            type="button"
                            disabled={registryUnread}
                            onClick={() => setCapabilityStatus(capability.id, 'ARCHIVED')}
                            className="btn btn--ghost"
                          >
                            ARCHIVE
                          </button>
                        </div>

                        {expanded && (
                          /* panel-settle: --m-settle / --e-settle, the system's
                             named motion for a panel arriving. See globals.css. */
                          <div className="panel-settle border border-[var(--hide-700)] bg-[var(--hide-900)] px-4 py-4">
                            <p className="t-body">{capability.description}</p>
                            <p className="mt-2 text-[length:var(--t-sm)] text-[var(--bone-400)]">Dependencies: {capability.dependencies || 'None listed'}</p>
                            <p className="mt-1 text-[length:var(--t-sm)] text-[var(--bone-400)]">Notes: {capability.notes || 'No additional notes'}</p>

                            {assignmentFocused && (
                              <div className="panel-settle mt-4 space-y-2">
                                <p className="t-eyebrow">Hand This To A Role</p>
                                <div {...chips}>
                                  {ROLE_OPTIONS.map((role) => {
                                    const assigned = capability.assignedRoles.includes(role);
                                    return (
                                      <button
                                        key={role}
                                        type="button"
                                        disabled={registryUnread}
                                        onClick={() => toggleCapabilityRole(capability.id, role)}
                                        className={chipClass(assigned, 'h-11 border px-3 text-[length:var(--t-xs)] font-bold disabled:opacity-50')}
                            data-on={desk && assigned ? '' : undefined}
                                      >
                                        {assigned ? '✓ ' : '— '}
                                        {role}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="mt-4 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'DRAFT')}
                                className="btn btn--ghost"
                              >
                                SET DRAFT
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'ACTIVE')}
                                className="btn"
                              >
                                SET ACTIVE
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'BLOCKED')}
                                className="btn btn--ghost"
                              >
                                SET BLOCKED
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => removeCapability(capability.id)}
                                className="btn btn--danger"
                              >
                                DELETE
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {desk ? null : <div className="hidden overflow-x-auto lg:block">
                  <div className="min-w-[1260px]">
                    <div className="grid grid-cols-[36px_100px_minmax(200px,1.3fr)_minmax(160px,1fr)_minmax(150px,1fr)_120px_130px_150px_170px] gap-2 border-b border-[color:var(--hide-700)] bg-[var(--hide-900)] px-4 py-3 text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-300)]">
                      {/* The select-all lives above the table, once. This
                          column is its header cell and carries only the label
                          for the ticks below it. */}
                      <span className="sr-only">Selected</span>
                      <span>ID</span>
                      <span>Capability</span>
                      <span>Category</span>
                      <span>Assigned Role(s)</span>
                      <span>Status</span>
                      <span>Visibility</span>
                      <span>Owner</span>
                      <span>Actions</span>
                    </div>

                    <div className="divide-y divide-[var(--hide-700)]">
                  {filteredCapabilities.map((capability) => {
                    const expanded = expandedCapabilityId === capability.id;
                    const assignmentFocused = assignmentFocusId === capability.id;
                    const picked = selection.has(capability.id);
                    return (
                      <div
                        key={capability.id}
                        className={`pickrow bg-[var(--hide-900)]${picked ? ' pickrow--picked' : ''}`}
                      >
                        <div className="grid grid-cols-[36px_100px_minmax(200px,1.3fr)_minmax(160px,1fr)_minmax(150px,1fr)_120px_130px_150px_170px] gap-2 px-4 py-3 text-[length:var(--t-sm)] text-[color:var(--bone-100)]">
                          <span>
                            <input
                              type="checkbox"
                              className="h-5 w-5 accent-[var(--brass-500)]"
                              checked={picked}
                              disabled={registryUnread}
                              onChange={() => setSelection((current) => toggleSelected(current, capability.id))}
                              aria-label={`Select ${capability.capabilityId} ${capability.name}`}
                            />
                          </span>
                          <span>{capability.capabilityId}</span>
                          <span>
                            <strong className="block text-[length:var(--t-sm)]">{capability.name}</strong>
                            <span className="t-muted">Last updated: {formatDateLabel(capability.updatedAt)}</span>
                          </span>
                          <span>{capability.group}</span>
                          <span>{capability.assignedRoles.length > 0 ? capability.assignedRoles.join(', ') : 'Unassigned'}</span>
                          <span>{capability.status}</span>
                          <span>{capability.visibility}</span>
                          <span>{capability.owner}</span>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedCapabilityId(expanded ? null : capability.id);
                                logTrace('capability viewed', capability.capabilityId);
                              }}
                              className="h-11 border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-2 text-[length:var(--t-xs)] font-bold text-[color:var(--bone-300)]"
                            >
                              VIEW
                            </button>
                            <button
                              type="button"
                              disabled={registryUnread}
                              onClick={() => beginEdit(capability)}
                              className="h-11 border border-[color:var(--hide-700)] bg-[var(--hide-900)] px-2 text-[length:var(--t-xs)] font-bold text-[color:var(--bone-300)]"
                            >
                              EDIT
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedCapabilityId(capability.id);
                                setAssignmentFocusId(capability.id);
                                logTrace('capability assigned', `Open assignment panel for ${capability.capabilityId}`);
                              }}
                              className="btn btn--ghost"
                            >
                              ASSIGN
                            </button>
                            <button
                              type="button"
                              disabled={registryUnread}
                              onClick={() => setCapabilityStatus(capability.id, 'ARCHIVED')}
                              className="btn btn--ghost"
                            >
                              ARCHIVE
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          /* panel-settle: --m-settle / --e-settle, the system's
                             named motion for a panel arriving. See globals.css. */
                          <div className="panel-settle border-t border-[var(--hide-700)] bg-[var(--hide-900)] px-4 py-4">
                            <p className="t-body">{capability.description}</p>
                            <p className="mt-2 text-[length:var(--t-sm)] text-[var(--bone-400)]">Dependencies: {capability.dependencies || 'None listed'}</p>
                            <p className="mt-1 text-[length:var(--t-sm)] text-[var(--bone-400)]">Notes: {capability.notes || 'No additional notes'}</p>

                            {assignmentFocused && (
                              <div className="panel-settle mt-4 space-y-2">
                                <p className="t-eyebrow">Hand This To A Role</p>
                                <div {...chips}>
                                  {ROLE_OPTIONS.map((role) => {
                                    const assigned = capability.assignedRoles.includes(role);
                                    return (
                                      <button
                                        key={role}
                                        type="button"
                                        disabled={registryUnread}
                                        onClick={() => toggleCapabilityRole(capability.id, role)}
                                        className={chipClass(assigned, 'h-11 border px-3 text-[length:var(--t-xs)] font-bold disabled:opacity-50')}
                            data-on={desk && assigned ? '' : undefined}
                                      >
                                        {assigned ? '✓ ' : '— '}
                                        {role}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div className="mt-4 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'DRAFT')}
                                className="btn btn--ghost"
                              >
                                SET DRAFT
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'ACTIVE')}
                                className="btn"
                              >
                                SET ACTIVE
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => setCapabilityStatus(capability.id, 'BLOCKED')}
                                className="btn btn--ghost"
                              >
                                SET BLOCKED
                              </button>
                              <button
                                type="button"
                                disabled={registryUnread}
                                onClick={() => removeCapability(capability.id)}
                                className="btn btn--danger"
                              >
                                DELETE
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                    </div>
                  </div>
                </div>}
              </article>
              )}
            </section>
          )}

          {activeTab === 'matrix' && (
            <section className="space-y-5">
              <article className={desk ? `mat-leather ${s.sheet}` : sheet}>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Assignment Board</h2>
                <p className="t-body mt-[var(--s3)]">
                  Every capability against every role. Tap a square to hand it over or take it back.
                </p>
                <div {...chips} className={desk ? s.chips : 'mt-4 flex flex-wrap gap-2'}>
                  {MATRIX_FILTER_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => {
                        setMatrixFilter(option.id);
                        logTrace('filter changed', `Matrix filter: ${option.label}`);
                      }}
                      className={chipClass(matrixFilter === option.id, 'h-11 border px-4 text-[length:var(--t-sm)] font-bold')}
                      data-on={desk && matrixFilter === option.id ? '' : undefined}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </article>

              {/* The board is a record of who holds what, so it is ruled paper
                  on the desk rather than another dark slab: .ledger supplies
                  the rules, the mono record voice (Law 4) and the head rule,
                  which is why every hand-rolled px/py/border on the rows below
                  is gone. .pap rides along with .mat-paper for one reason --
                  .mat-paper restates the t-* inks for a light ground and .pap
                  restates the .empty ones, and the filtered-to-nothing state
                  lives inside this table. */}
              <article className={desk ? `mat-paper pap ${s.board}` : 'mat-paper pap overflow-x-auto rounded-[var(--r-md)] p-[var(--s4)]'}>
                <table className="ledger min-w-[1300px]">
                  <caption className="text-left">Assignment board</caption>
                  <thead>
                    <tr>
                      <th scope="col">Capability</th>
                      {ROLE_OPTIONS.map((role) => (
                        <th key={role} scope="col">
                          {role}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {/*
                      A board filtered down to nothing used to render as bare
                      column headings over blank space, which reads as broken
                      rather than filtered. The row spans the whole board so the
                      message sits under the headings instead of stacking into
                      the first column.
                    */}
                    {matrixCapabilities.length === 0 && (
                      <tr>
                        <td colSpan={ROLE_OPTIONS.length + 1}>
                          {capabilities.length === 0 ? (
                            <div className="empty">
                              <div className="empty-glyph" aria-hidden="true">⌾</div>
                              <div className="empty-title">Nothing to assign yet</div>
                              <p className="empty-msg mx-auto">
                                The board fills in as capabilities go on file. Build one first, then come back
                                and hand it to the roles that need it.
                              </p>
                              <div className="empty-action">
                                <button type="button" onClick={() => setActiveTab('builder')} className="btn">
                                  OPEN THE BUILDER
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="empty">
                              <div className="empty-glyph" aria-hidden="true">⊘</div>
                              <div className="empty-title">Nothing in that cut</div>
                              <p className="empty-msg mx-auto">
                                This gym has no{' '}
                                {MATRIX_FILTER_OPTIONS.find((option) => option.id === matrixFilter)?.missing ??
                                  'capabilities'}{' '}
                                right now. All {capabilities.length} capabilities are still on file — clear the
                                cut to see them.
                              </p>
                              <div className="empty-action">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMatrixFilter('all');
                                    logTrace('filter changed', 'Matrix filter: Show All');
                                  }}
                                  className="btn"
                                >
                                  SHOW ALL
                                </button>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                    {matrixCapabilities.map((capability) => (
                      <tr key={capability.id}>
                        <td>
                          <p className="font-semibold">{capability.capabilityId} - {capability.name}</p>
                          <p className="ledger-id">{capability.group} • {capability.status}</p>
                        </td>
                        {ROLE_OPTIONS.map((role) => {
                          const assigned = capability.assignedRoles.includes(role);
                          const needsReview = assigned && capability.status === 'DRAFT';
                          let assignmentClass = 'border-[var(--hide-700)] bg-[var(--hide-900)] text-[color:var(--bone-300)]';
                          let marker = '—';
                          if (needsReview) {
                            // The ground moved to paper, and --restricted-ink is
                            // a light ink: it was legible on a 22%-orange wash
                            // over ink and is not over paper. Same rung, same
                            // glyph, on the dark chip .badge--restricted already
                            // uses -- the ladder is unchanged.
                            assignmentClass = 'border-[color:var(--restricted)] bg-[var(--hide-900)] text-[color:var(--restricted-ink)]';
                            marker = '⚠';
                          } else if (assigned) {
                            assignmentClass = 'border-[color:var(--brass-700)] bg-[var(--accent-strong)] text-[color:var(--accent-ink)]';
                            marker = '✓';
                          }
                          return (
                            <td key={role} data-own={desk ? '' : undefined}>
                              <button
                                type="button"
                                disabled={registryUnread}
                                aria-label={`${marker} ${role}, ${capability.name}: ${registryUnread ? 'not read' : needsReview ? 'assigned, still a draft' : assigned ? 'assigned' : 'not assigned'}`}
                                onClick={() => toggleCapabilityRole(capability.id, role)}
                                className={desk ? s.square : `h-11 min-w-[90px] border px-2 text-[length:var(--t-xs)] font-bold disabled:opacity-50 ${assignmentClass}`}
                                data-on={desk && assigned ? (needsReview ? 'draft' : '') : undefined}
                              >
                                {marker}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </article>
            </section>
          )}

          {activeTab === 'builder' && (
            <section className="space-y-5">
              <article className={desk ? `mat-leather ${s.sheet}` : brightSheet}>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Capability Builder</h2>
                <p className="t-body mt-[var(--s3)]">
                  Create and manage capability definitions without leaving the desk.
                </p>

                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-name">Capability Name</label>
                    <input
                      id="builder-name"
                      value={builderName}
                      onChange={(event) => setBuilderName(event.target.value)}
                      className="input"
                    />
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-capability-id">Capability ID</label>
                    <input
                      id="builder-capability-id"
                      value={builderCapabilityId}
                      onChange={(event) => setBuilderCapabilityId(event.target.value)}
                      placeholder="CAP-###"
                      className="input"
                    />
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-category">Category</label>
                    <input
                      id="builder-category"
                      value={builderCategory}
                      onChange={(event) => setBuilderCategory(event.target.value)}
                      className="input"
                    />
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-owner">Owner / Steward</label>
                    <input
                      id="builder-owner"
                      value={builderOwner}
                      onChange={(event) => setBuilderOwner(event.target.value)}
                      className="input"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-description">Description</label>
                    <textarea
                      id="builder-description"
                      value={builderDescription}
                      onChange={(event) => setBuilderDescription(event.target.value)}
                      className={desk ? 'input min-h-[110px] w-full' : 'min-h-[110px] w-full border border-[color:var(--hide-700)] bg-[var(--hide-950)] px-3 py-2 text-[length:var(--t-sm)] text-[color:var(--bone-100)]'}
                    />
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-primary-role">Primary Role</label>
                    <select
                      id="builder-primary-role"
                      value={builderPrimaryRole}
                      onChange={(event) => setBuilderPrimaryRole(event.target.value as RoleName)}
                      className="input"
                    >
                      {ROLE_OPTIONS.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-status">Status</label>
                    <select
                      id="builder-status"
                      value={builderStatus}
                      onChange={(event) => setBuilderStatus(event.target.value as CapabilityStatus)}
                      className="input"
                    >
                      <option value="DRAFT">Draft</option>
                      <option value="ACTIVE">Active</option>
                      <option value="BLOCKED">Blocked</option>
                      <option value="ARCHIVED">Archived</option>
                    </select>
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-visibility">Visibility</label>
                    <select
                      id="builder-visibility"
                      value={builderVisibility}
                      onChange={(event) => setBuilderVisibility(event.target.value as CapabilityVisibility)}
                      className="input"
                    >
                      <option value="Internal">Internal</option>
                      <option value="Role-Bound">Role-Bound</option>
                      <option value="Public Placeholder">Public Placeholder</option>
                    </select>
                  </div>

                  <div>
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-dependencies">Dependencies</label>
                    <input
                      id="builder-dependencies"
                      value={builderDependencies}
                      onChange={(event) => setBuilderDependencies(event.target.value)}
                      className="input"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <p className="t-label mb-[var(--s3)] block">Secondary Roles</p>
                    <div {...chips}>
                      {ROLE_OPTIONS.filter((role) => role !== builderPrimaryRole).map((role) => {
                        const selected = builderSecondaryRoles.includes(role);
                        return (
                          <button
                            key={role}
                            type="button"
                            onClick={() => toggleSecondaryRole(role)}
                            className={chipClass(selected, 'h-11 border px-3 text-[length:var(--t-xs)] font-bold')}
                            data-on={desk && selected ? '' : undefined}
                          >
                            {selected ? '✓ ' : ''}
                            {role}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="lg:col-span-2">
                    <label className="t-label mb-[var(--s3)] block" htmlFor="builder-notes">Notes</label>
                    <textarea
                      id="builder-notes"
                      value={builderNotes}
                      onChange={(event) => setBuilderNotes(event.target.value)}
                      className={desk ? 'input min-h-[110px] w-full' : 'min-h-[90px] w-full border border-[color:var(--hide-700)] bg-[var(--hide-950)] px-3 py-2 text-[length:var(--t-sm)] text-[color:var(--bone-100)]'}
                    />
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={registryUnread}
                    onClick={saveCapability}
                    className="btn"
                  >
                    SAVE CAPABILITY
                  </button>
                  <button
                    type="button"
                    onClick={resetBuilder}
                    className="btn btn--ghost"
                  >
                    RESET FORM
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetBuilder();
                      setActiveTab('library');
                    }}
                    className="btn btn--ghost"
                  >
                    CANCEL
                  </button>
                </div>
              </article>
            </section>
          )}

          {activeTab === 'revenue' && <RevenueFundingCenter />}

          <section className={desk ? `mat-leather--raised ${s.slip}` : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]'}>
            <button
              type="button"
              onClick={() => setTelemetryAsked(!showTelemetry)}
              className="btn btn--ghost"
            >
              {showTelemetry ? 'Hide' : 'Show'} what changed this session
            </button>

            {/* THE BRACKETED MONO LOG LINE IS THE AFTER-HOURS IDIOM.

                This read `[{timestamp}] {action} - {detail}` in font-mono,
                newest first, on a dark slab -- the same shape the night room's
                event feed prints, inside .room--office. The record it keeps is
                the office's own (what YOU changed at this desk, this session),
                so it stays; only the hand it is written in changes. .ledger is
                what an office writes a running record in: ruled paper, one row
                per entry, the time in its own column. The empty state was
                already the clerk's own voice and is untouched. */}
            {showTelemetry && (
              <div className={`panel-settle mt-3 overflow-y-auto ${desk ? 'max-h-[420px]' : 'max-h-[220px]'}`}>
                {eventTraces.length === 0 ? (
                  <div className="empty" style={{ padding: 'var(--s6) var(--s5)' }}>
                    <div className="empty-title">Nothing logged yet</div>
                    <p className="empty-msg mx-auto">
                      Every switch you flip, filter you set, and capability you save gets written here for as
                      long as this tab stays open.
                    </p>
                  </div>
                ) : (
                  <div className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]">
                    <table className="ledger">
                      <caption className="text-left">This session</caption>
                      <thead>
                        <tr>
                          <th scope="col">Time</th>
                          <th scope="col">What changed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {eventTraces.map((trace, index) => (
                          <tr key={`${trace.timestamp}-${index}`}>
                            <td className="ledger-id whitespace-nowrap">{trace.timestamp}</td>
                            <td>
                              {trace.action}
                              <span className="ledger-val">{trace.detail}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4">
              <button
                type="button"
                onClick={() => setShowIntegrationStubs((current) => !current)}
                className="btn btn--ghost"
              >
                {showIntegrationStubs ? 'Hide' : 'Show'} what still needs wiring
              </button>

              {showIntegrationStubs && (
                <div className="panel-settle mt-3 border border-[var(--hide-700)] bg-[var(--hide-900)]">
                  {/*
                    This list is the platform being honest about its own seams,
                    which is the convention and stays. What it lacked was any
                    mark saying so -- it read as a feature list. The brass stamp
                    is how the rest of the app says "drawn, not wired".
                  */}
                  <p className="border-b border-[var(--hide-700)] px-4 py-3">
                    <span className="stamp stamp--brass stamp--flat">Planned — Not Yet Implemented</span>
                  </p>
                  {INTEGRATION_STUBS.map((item) => (
                    <div key={item} className="border-b border-[var(--hide-700)] px-4 py-3 text-[length:var(--t-sm)] text-[var(--bone-400)] last:border-b-0">
                      {item}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </>
  );
}

/**
 * Every part of this console is one gym's record: the capability registry
 * and the gym admin access flags are read from routes that refuse the
 * platform owner (OD-2026-10-10-004 ruling 3), and an editor it could open
 * but never save is worse than no editor. The platform owner is pointed at
 * the platform screens instead, the way /admin/athletes already does.
 */
function CapabilityRoomWrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Console</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>Capabilities are set per gym</h1>
        <p className="t-body">
          This room holds one organization&apos;s capabilities and what its admins may switch. As platform owner you
          create organizations and appoint their admins, and they set it from there.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-[var(--s3)]">
          <Link href="/admin/platform" className="btn">
            Omega
          </Link>
          <Link href="/admin/organizations" className="btn btn--ghost">
            Get Your Gym Online
          </Link>
          <Link href="/admin/system" className="btn btn--ghost">
            System
          </Link>
        </div>
      </div>
    </main>
  );
}

function AdminCapabilitiesRoleSwitch() {
  const pilotSession = usePilotSession();

  // Nothing is asked until the session is read, so no gym read goes out on
  // behalf of a platform owner.
  if (pilotSession.loading) {
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <p className="t-body">Loading...</p>
      </main>
    );
  }

  if (pilotSession.role === 'platform_owner') {
    return <CapabilityRoomWrongRoleNotice />;
  }

  return <AdminCapabilitiesConsole pilotSession={pilotSession} />;
}

export default function AdminCapabilitiesPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <AdminCapabilitiesRoleSwitch />
    </RoleSessionGate>
  );
}
