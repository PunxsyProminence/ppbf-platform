'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import AdminAthleteCoachNotes from '@/components/AdminAthleteCoachNotes';
import NameForFamiliesField, { type NameForFamiliesOutcome } from '@/components/NameForFamiliesField';
import TrackAssignmentControl from '@/components/TrackAssignmentControl';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import {
  bareTypedStaffName,
  coachDisplayNameFor,
  deriveCoachDisplayName,
  numberSameNames,
} from '@/src/shared/coachDisplayName';
import { formatGymDateShort } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';

import s from './FileCabinet.module.css';

/** A row of pilot.athletes as GET /api/pilot/athletes/list returns it. */
interface RosterAthlete {
  athlete_id: string;
  full_name: string;
  dob: string;
  weight_class: string;
  gym_status: string;
  emergency_contact: string;
  active_flag: boolean;
  coach_id: string;
  created_at: string;
  updated_at: string;
  /** The name staff confirmed for other families, or null. */
  name_for_families: string | null;
  name_for_families_confirmed_at: string | null;
}

interface CoachOption {
  account_id: string;
  login_email: string | null;
  /** The name the gym typed on the people screen (Q1 part B), or null. */
  staff_display_name?: string | null;
  /** When the account was added; tells two same-named coaches apart. */
  created_at?: string | null;
}

type RosterLoadState = 'loading' | 'loaded' | 'unavailable';

// The six fields the form corrects, and the seven values it was opened with
// (the six plus left the gym / back). `opened` goes with every save so the
// server can refuse one made from a screen that no longer shows the record.
const DRAFT_FIELDS = ['full_name', 'dob', 'weight_class', 'gym_status', 'emergency_contact', 'coach_id'] as const;
type DraftField = (typeof DRAFT_FIELDS)[number];
type Drafts = Record<DraftField, string>;
type OpenedValues = Drafts & { active_flag: boolean };

const FIELD_LABELS: Record<DraftField | 'active_flag', string> = {
  full_name: 'name',
  dob: 'date of birth',
  weight_class: 'weight class',
  gym_status: 'gym status',
  emergency_contact: 'emergency contact',
  coach_id: 'coach',
  active_flag: 'left the gym or back',
};

// One deadline over the whole save, its answer's body included.
const SAVE_DEADLINE_MS = 15_000;

function openedFrom(athlete: RosterAthlete): OpenedValues {
  return {
    full_name: athlete.full_name,
    dob: athlete.dob,
    weight_class: athlete.weight_class,
    gym_status: athlete.gym_status,
    emergency_contact: athlete.emergency_contact,
    coach_id: athlete.coach_id,
    active_flag: athlete.active_flag,
  };
}

type SaveAnswer = { kind: 'saved' } | { kind: 'conflict' } | { kind: 'refused'; message: string } | { kind: 'unknown' };

async function sendAthleteUpdate(body: unknown): Promise<SaveAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SAVE_DEADLINE_MS);
  try {
    const response = await fetch(`${apiBase()}/api/pilot/athletes/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // A 2xx is done, whatever its body.
    if (response.ok) return { kind: 'saved' };
    if (response.status >= 500) return { kind: 'unknown' };
    const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    if (response.status === 409 && payload.code === 'ATHLETE_RECORD_CHANGED') return { kind: 'conflict' };
    return { kind: 'refused', message: payload.error || 'That correction was refused. Nothing was saved.' };
  } catch {
    return { kind: 'unknown' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * CT-15: a row of pilot.emergency_contacts, as POST /api/pilot/intake/domain-get
 * returns it under `emergency_contacts`. This is the AUTHORITATIVE emergency
 * contact record -- structured, with a verified relationship and phone --
 * unlike RosterAthlete.emergency_contact, which is a free-text note.
 */
interface StructuredEmergencyContact {
  contact_id: string;
  full_name: string;
  relationship_to_athlete: string;
  phone: string;
  email: string | null;
  is_primary: boolean;
}

type EmergencyContactsLoadState = 'idle' | 'loading' | 'loaded' | 'unavailable';

function normalizeStructuredContact(row: unknown): StructuredEmergencyContact | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const record = row as Record<string, unknown>;
  const contactId = readString(record.contact_id).trim();
  const fullName = readString(record.full_name).trim();
  const phone = readString(record.phone).trim();
  if (!contactId || !fullName || !phone) {
    return null;
  }

  return {
    contact_id: contactId,
    full_name: fullName,
    relationship_to_athlete: readString(record.relationship_to_athlete),
    phone,
    email: typeof record.email === 'string' && record.email.trim() ? record.email : null,
    is_primary: record.is_primary === true,
  };
}

/**
 * pilot.athletes.gym_status is plain `text` with no database constraint, so
 * the vocabulary is only held together by convention: these are the values the
 * seed importer documents, the gate scripts write, and the roster-create form
 * offers, and the coach workspace displays verbatim as an athlete's track. A
 * free-text box here would fragment all of them.
 */
const GYM_STATUS_OPTIONS = [
  { value: 'active', label: 'Active - training and competing' },
  { value: 'training', label: 'Training - in the gym, not competing yet' },
  { value: 'inactive', label: 'Inactive - on the roster but not attending' },
];

/**
 * pilot.athletes.dob is a `date` column and node-postgres hands it back as a
 * timestamp, which <input type="date"> silently discards rather than reject.
 * On this screen a discarded date of birth would look like a blank one, and
 * blanking it is exactly the mistake this screen exists to undo.
 */
function toDateInputValue(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }

  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return match ? match[1] : '';
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * A row that cannot be read is counted, never quietly dropped: a child missing
 * from this list is a child whose record nobody can correct, and a shorter
 * list is indistinguishable from a smaller gym.
 */
function normalizeRosterAthlete(row: unknown): RosterAthlete | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const record = row as Record<string, unknown>;
  const athleteId = readString(record.athlete_id).trim();
  const createdAt = readString(record.created_at);
  const dob = toDateInputValue(record.dob);

  if (!athleteId || !createdAt || !dob) {
    return null;
  }

  return {
    athlete_id: athleteId,
    full_name: readString(record.full_name),
    dob,
    weight_class: readString(record.weight_class),
    gym_status: readString(record.gym_status),
    emergency_contact: readString(record.emergency_contact),
    active_flag: record.active_flag === true,
    coach_id: readString(record.coach_id),
    created_at: createdAt,
    updated_at: readString(record.updated_at),
    name_for_families: readString(record.name_for_families) || null,
    name_for_families_confirmed_at: readString(record.name_for_families_confirmed_at) || null,
  };
}

/**
 * Shown when someone reaches this page whose role cannot use it -- in practice
 * a platform owner arriving by bookmark or typed URL. Every route behind this
 * console is organization-scoped and rejects a platform owner by design:
 * correcting a gym's athlete records belongs to that gym's admin.
 */
function WrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Console</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>Athlete records are managed per gym</h1>
        <p className="t-body">
          This console corrects one organization&apos;s athlete records. As platform owner you create organizations
          and appoint their admins, and they take it from there.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-[var(--s3)]">
          <Link href="/admin/organizations" className="btn">
            Get Your Gym Online
          </Link>
          <Link href="/admin/platform" className="btn btn--ghost">
            Omega
          </Link>
        </div>
      </div>
    </main>
  );
}

/** The question asked inside a folder stands in a drawer that scrolls: it is brought into sight once, as it is asked. */
const intoSight = (asked: HTMLElement | null) => asked?.scrollIntoView?.({ block: 'nearest' });

/** The open file in the new look: one folder round every paper of this athlete, their name on its tab. */
function OpenFile({ files, name, children }: { files: boolean; name: string; children: ReactNode }) {
  return files ? <div className={s.file} data-name={name}>{children}</div> : <>{children}</>;
}

function AthleteRecordsConsoleContent() {
  const files = useRoomLook('athleteFiles') === 'new';
  const room = useRef<HTMLDivElement | null>(null);
  // The app's bar stays at the top of the window, one row high or three, and the open file's tab stops under it.
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!files || !bar) return undefined;
    const measure = () => room.current?.style.setProperty('--bar', `${bar.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, [files]);
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [unreadableRows, setUnreadableRows] = useState(0);
  const [rosterLoad, setRosterLoad] = useState<RosterLoadState>('loading');
  // Best-effort, independent of the roster load above: attendance rollup is
  // a separate reporting surface (attendanceReporting.ts) that a
  // platform_owner viewing this page cannot read at all (org-private data),
  // and a coach can only read their own classes' athletes. A missing or
  // partial map here must never block or blank the roster itself -- it only
  // means the rate column reads as "no data" for whichever athletes it
  // could not resolve.
  const [attendanceRateByAthlete, setAttendanceRateByAthlete] = useState<Record<string, number | null>>({});
  const [coaches, setCoaches] = useState<CoachOption[]>([]);
  const [coachesAvailable, setCoachesAvailable] = useState(false);
  // Every coach the staff list names, active or not: a coach who has left is
  // still the name on an athlete's record. `coaches` above is only the ones
  // who can be chosen.
  const [coachDirectory, setCoachDirectory] = useState<CoachOption[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [nameOutcome, setNameOutcome] = useState<NameForFamiliesOutcome | null>(null);

  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [confirmingStatusChange, setConfirmingStatusChange] = useState(false);
  // "Correct Record" on another athlete while this one has unsaved corrections
  // asks first, rather than overwriting the form (UXB-27).
  const [pendingSwitch, setPendingSwitch] = useState<RosterAthlete | null>(null);

  const [draftFullName, setDraftFullName] = useState('');
  const [draftDob, setDraftDob] = useState('');
  const [draftWeightClass, setDraftWeightClass] = useState('');
  const [draftGymStatus, setDraftGymStatus] = useState('');
  const [draftEmergencyContact, setDraftEmergencyContact] = useState('');
  const [draftCoachId, setDraftCoachId] = useState('');
  // What the open record held when it was opened, or when a newer record was
  // last taken into the form. Unsaved edits are measured against it.
  const [opened, setOpened] = useState<OpenedValues | null>(null);
  const [rosterStale, setRosterStale] = useState(false);
  const rosterLoadRef = useRef<RosterLoadState>('loading');
  // Read after an await, so they hold what is on screen now, not at the send.
  const openedRef = useRef<OpenedValues | null>(null);
  const draftsRef = useRef<Drafts>({ full_name: '', dob: '', weight_class: '', gym_status: '', emergency_contact: '', coach_id: '' });
  const selectedIdRef = useRef('');
  const saveSeqRef = useRef(0);
  const savingRef = useRef(false);
  // Two saves on this page can have re-reads out at once. A read is taken only
  // when it started after the one last taken, so the newest is what shows.
  const loadSeqRef = useRef(0);
  const loadTakenRef = useRef(0);
  const loadFailedRef = useRef(0);
  const nameSeqRef = useRef(0);

  // CT-15: the structured, authoritative emergency contacts for whichever
  // athlete is open -- a SEPARATE read from the roster row above, because
  // pilot.emergency_contacts is a separate table from the free-text note this
  // form corrects. Independent of `selected` so opening one athlete's record
  // does not show a stale list carried over from the last one while this
  // fetch is still in flight.
  const [emergencyContacts, setEmergencyContacts] = useState<StructuredEmergencyContact[]>([]);
  const [emergencyContactsLoad, setEmergencyContactsLoad] = useState<EmergencyContactsLoadState>('idle');

  // Returns the roster it read, or null when the read failed. A re-read after
  // a save (`keepOnFailure`) that fails keeps the list already on screen and
  // says so, so the open record and its typing stay; any other failed read
  // clears the list as before.
  const load = useCallback(async (options: { keepOnFailure?: boolean } = {}): Promise<RosterAthlete[] | null> => {
    const loadSeq = ++loadSeqRef.current;
    if (!options.keepOnFailure) setError('');

    // One deadline for both reads, bodies included: a read that hangs after a
    // save must not hold the form on "Saving..." for good.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SAVE_DEADLINE_MS);
    try {
      const [rosterResult, staffResult] = await Promise.allSettled([
        fetch(`${apiBase()}/api/pilot/athletes/list`, { method: 'GET', credentials: 'include', signal: controller.signal }),
        fetch(`${apiBase()}/api/pilot/admin/staff`, { method: 'GET', credentials: 'include', signal: controller.signal }),
      ]);

      // A read is good only with a 2xx and the list it promised.
      const payload = rosterResult.status === 'fulfilled' && rosterResult.value.ok
        ? (await rosterResult.value.json().catch(() => null)) as { items?: unknown } | null
        : null;
      let readable: RosterAthlete[] | null = null;
      if (!payload || !Array.isArray(payload.items)) {
        if (options.keepOnFailure && rosterLoadRef.current === 'loaded') {
          loadFailedRef.current = Math.max(loadFailedRef.current, loadSeq);
          if (loadSeq > loadTakenRef.current) setRosterStale(true);
        } else {
          setRoster([]);
          setUnreadableRows(0);
          setRosterLoad('unavailable');
          rosterLoadRef.current = 'unavailable';
        }
      } else {
        const rows: unknown[] = payload.items;
        readable = rows
          .map(normalizeRosterAthlete)
          .filter((athlete): athlete is RosterAthlete => athlete !== null);

        if (loadSeq > loadTakenRef.current) {
          loadTakenRef.current = loadSeq;
          setRoster(readable);
          setUnreadableRows(rows.length - readable.length);
          setRosterLoad('loaded');
          rosterLoadRef.current = 'loaded';
          // Still stale when a read that started later has failed.
          setRosterStale(loadSeq < loadFailedRef.current);
        }
      }

      // The coach directory only decides whether the assignment can be changed
      // here. Losing it must not cost the admin the ability to fix a name or a
      // date of birth, and it must never reassign the athlete by default.
      if (staffResult.status !== 'fulfilled' || !staffResult.value.ok) {
        setCoachesAvailable(false);
        return readable;
      }

      const staffPayload = (await staffResult.value.json().catch(() => ({}))) as {
        ok?: boolean;
        members?: Array<{ account_id?: string; login_email?: string | null; staff_display_name?: string | null; role?: string; active_flag?: boolean; membership_active?: boolean; created_at?: string | null }>;
      };

      if (staffPayload.ok !== true) {
        setCoachesAvailable(false);
        return readable;
      }

      const everyCoach = (staffPayload.members ?? [])
        .filter((member) => member.role === 'coach')
        .map((member) => {
          const selectable = member.active_flag !== false && member.membership_active !== false;
          return {
            account_id: readString(member.account_id),
            login_email: member.login_email ?? null,
            // Only for a coach still active here, as every server reader gates it
            // (staffDisplayNameRead.ts): one who has left is named from the login.
            staff_display_name: selectable ? member.staff_display_name ?? null : null,
            created_at: member.created_at ?? null,
            selectable,
          };
        })
        .filter((coach) => coach.account_id.length > 0);
      const asOption = ({ account_id, login_email, staff_display_name, created_at }: CoachOption): CoachOption => (
        { account_id, login_email, staff_display_name, created_at }
      );
      setCoachDirectory(everyCoach.map(asOption));
      setCoaches(everyCoach.filter((coach) => coach.selectable).map(asOption));
      setCoachesAvailable(true);
      return readable;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/scheduler/attendance-summary`, {
          method: 'GET',
          credentials: 'include',
        });
        if (!response.ok) return;
        const payload = (await response.json().catch(() => ({}))) as {
          athletes?: Array<{ athlete_id?: string; attendance_rate?: number | null }>;
        };
        const byAthlete: Record<string, number | null> = {};
        for (const row of payload.athletes ?? []) {
          if (typeof row.athlete_id === 'string') {
            byAthlete[row.athlete_id] = row.attendance_rate ?? null;
          }
        }
        setAttendanceRateByAthlete(byAthlete);
      } catch {
        // No attendance column is a smaller loss than a broken roster page.
      }
    })();
  }, []);

  // CT-15: fetches the authoritative structured contacts for whichever
  // athlete is open, the same route /admin/consent already calls for a
  // different domain (POST with { athlete_id }, response keyed by domain
  // name). Cleared, not left stale, the moment no athlete is selected or a
  // different one opens -- otherwise closing a record and opening the next
  // one could show the PREVIOUS athlete's contacts for one render.
  useEffect(() => {
    if (!selectedId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEmergencyContacts([]);
      setEmergencyContactsLoad('idle');
      return;
    }

    let cancelled = false;
    setEmergencyContacts([]);
    setEmergencyContactsLoad('loading');

    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/intake/domain-get`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ athlete_id: selectedId }),
        });
        if (cancelled) return;

        if (!response.ok) {
          setEmergencyContacts([]);
          setEmergencyContactsLoad('unavailable');
          return;
        }

        const payload = (await response.json().catch(() => ({}))) as { emergency_contacts?: unknown[] };
        const contacts = (payload.emergency_contacts ?? [])
          .map(normalizeStructuredContact)
          .filter((contact): contact is StructuredEmergencyContact => contact !== null);

        setEmergencyContacts(contacts);
        setEmergencyContactsLoad('loaded');
      } catch {
        if (!cancelled) {
          setEmergencyContacts([]);
          setEmergencyContactsLoad('unavailable');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const selected = useMemo(
    () => roster.find((athlete) => athlete.athlete_id === selectedId) ?? null,
    [roster, selectedId],
  );

  // The row names the coach the way the notes sign them ("Coach Ppbf"), not
  // by the account id behind them (F-058). The staff list is read first; an
  // email-shaped id that is not on it is named from itself; anything else is
  // said plainly rather than printed as an id.
  const coachNameFor = useCallback((coachId: string) => {
    const known = coachDirectory.find((coach) => coach.account_id === coachId);
    // The name the gym typed comes first (Q1 part B), then the login.
    if (known && (bareTypedStaffName(known.staff_display_name, known.account_id) || known.login_email)) {
      return coachDisplayNameFor(known.staff_display_name, known.login_email, known.account_id);
    }
    if (coachId.includes('@')) return deriveCoachDisplayName(coachId);
    // On the staff list, with no login address to name them from: they are
    // listed, so "not on the staff list" would be false.
    if (known) return 'coach name not available';
    // Not found is only a statement once the staff list has been read; until
    // then (or if it could not be) the name is simply not known here.
    return coachesAvailable ? 'coach not on the staff list' : 'coach name not available';
  }, [coachDirectory, coachesAvailable]);

  const visibleRoster = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return roster;
    return roster.filter((athlete) =>
      athlete.full_name.toLowerCase().includes(needle) || athlete.athlete_id.toLowerCase().includes(needle));
  }, [roster, filter]);

  // A coach who has since been deactivated is still this athlete's coach, and
  // a picker that omitted them would reassign the child to whoever happened to
  // sort first the next time anyone saved.
  const coachChoices = useMemo(() => {
    if (!selected) return coaches;
    return coaches.some((coach) => coach.account_id === selected.coach_id)
      ? coaches
      : [{ account_id: selected.coach_id, login_email: null }, ...coaches];
  }, [coaches, selected]);

  // The picker names coaches the way the row and the notes do. Two who read the
  // same are numbered, and dated when the date is known, as on /admin/people;
  // never told apart by a sign-in address or account id (OD-2026-10-06-025).
  const coachOptionLabel = useMemo(() => {
    const entries = coachChoices.map((coach) => {
      // A coach who has left is not among the choosable ones; the directory has them.
      const known = coachDirectory.find((entry) => entry.account_id === coach.account_id);
      const added = known?.created_at ?? coach.created_at;
      return { name: coachNameFor(coach.account_id), added: added ? formatGymDateShort(added) : null };
    });
    const labels = numberSameNames(entries);
    return new Map(coachChoices.map((coach, index) => [coach.account_id, labels[index]]));
  }, [coachChoices, coachDirectory, coachNameFor]);

  // What a confirm did, said against the newest read: a save the record no longer
  // shows (a correction since, or another member of staff) is not said as "now see".
  const nameSaved = nameOutcome?.saved;
  const nameSavedRow = nameSaved && roster.find((athlete) => athlete.athlete_id === nameSaved.athleteId);
  const nameSavedShows = !nameSaved || (nameSavedRow?.full_name === nameSaved.recordedName
    && (nameSavedRow.name_for_families ?? '') === nameSaved.name
    && nameSavedRow.name_for_families_confirmed_at === nameSaved.confirmedAt);
  let shownNameOutcome = nameOutcome;
  if (nameSaved && rosterStale) {
    shownNameOutcome = {
      ok: true,
      message: `The name other families see for ${nameSaved.recordedName} was saved, but the record could not be read again, so this screen may not show it.`,
    };
  } else if (nameSaved && !nameSavedShows) {
    shownNameOutcome = { ok: true, message: `The record for ${nameSaved.recordedName} has changed since that name was saved.` };
  }

  async function takeNameOutcome(outcome: NameForFamiliesOutcome | null) {
    const seq = ++nameSeqRef.current;
    if (!outcome) {
      setNameOutcome(null);
      return;
    }
    if (!outcome.saved) setNameOutcome(outcome);
    await load({ keepOnFailure: true });
    if (outcome.saved && seq === nameSeqRef.current) setNameOutcome(outcome);
  }

  function requestRecord(athlete: RosterAthlete) {
    if (hasUnsavedEdits && selectedId !== athlete.athlete_id) {
      setPendingSwitch(athlete);
      return;
    }
    openRecord(athlete);
  }

  function setDrafts(values: Drafts) {
    draftsRef.current = {
      full_name: values.full_name,
      dob: values.dob,
      weight_class: values.weight_class,
      gym_status: values.gym_status,
      emergency_contact: values.emergency_contact,
      coach_id: values.coach_id,
    };
    setDraftFullName(values.full_name);
    setDraftDob(values.dob);
    setDraftWeightClass(values.weight_class);
    setDraftGymStatus(values.gym_status);
    setDraftEmergencyContact(values.emergency_contact);
    setDraftCoachId(values.coach_id);
  }

  // Typing goes through here, so a save's answer reads what is typed now.
  function setDraft(field: DraftField, value: string) {
    setDrafts({ ...draftsRef.current, [field]: value });
  }

  function setOpenedValues(values: OpenedValues | null) {
    openedRef.current = values;
    setOpened(values);
  }

  function discardEdits() {
    if (opened) setDrafts(opened);
  }

  function openRecord(athlete: RosterAthlete) {
    setPendingSwitch(null);
    setSelectedId(athlete.athlete_id);
    selectedIdRef.current = athlete.athlete_id;
    setConfirmingStatusChange(false);
    setError('');
    setNotice('');
    setNameOutcome(null);
    const values = openedFrom(athlete);
    setOpenedValues(values);
    setDrafts(values);
  }

  /**
   * The one way a newer record comes into the form: after a save, a 409 and a
   * lost answer. A field the person changed (draft differs from opened) keeps
   * what they typed; one they did not touch takes the new value. `opened`
   * becomes the new record. Returns the fields the record moved on, and of
   * those the ones the person had also changed to something else.
   */
  function takeRecord(athlete: RosterAthlete): { moved: Array<DraftField | 'active_flag'>; both: DraftField[] } {
    const before = openedRef.current;
    const typed = draftsRef.current;
    const now = openedFrom(athlete);
    const next = { ...typed };
    const moved: Array<DraftField | 'active_flag'> = [];
    const both: DraftField[] = [];
    // The server keeps text trimmed: "Ann " typed is "Ann" on the record.
    const same = (x: string, y: string) => x.trim() === y.trim();
    for (const field of DRAFT_FIELDS) {
      const touched = before ? !same(typed[field], before[field]) : false;
      // What was typed, once the record says the same, is the record's value.
      if (!touched || same(typed[field], now[field])) next[field] = now[field];
      if (before && now[field] !== before[field]) {
        moved.push(field);
        if (touched && !same(typed[field], now[field])) both.push(field);
      }
    }
    if (before && now.active_flag !== before.active_flag) moved.push('active_flag');
    setOpenedValues(now);
    setDrafts(next);
    return { moved, both };
  }

  const drafts: Drafts = {
    full_name: draftFullName,
    dob: draftDob,
    weight_class: draftWeightClass,
    gym_status: draftGymStatus,
    emergency_contact: draftEmergencyContact,
    coach_id: draftCoachId,
  };

  // Left the gym or back, as the record held when last read into the form:
  // the same value "Mark as left" / "Mark as back" sends the opposite of.
  const openActive = opened?.active_flag ?? selected?.active_flag ?? false;

  const hasUnsavedEdits = Boolean(selected) && Boolean(opened)
    && DRAFT_FIELDS.some((field) => drafts[field] !== opened?.[field]);

  // Every field is `not null` server-side and a blank one comes back as a
  // generic 500, so the save stays down until they are all filled.
  const draftComplete = Boolean(
    draftFullName.trim()
    && draftDob
    && draftWeightClass.trim()
    && draftGymStatus
    && draftEmergencyContact.trim()
    && draftCoachId,
  );

  function holdsWords(field: DraftField, athlete: RosterAthlete): string {
    if (field === 'coach_id') return coachNameFor(athlete.coach_id);
    if (field === 'dob') return formatCalendarDay(athlete.dob) ?? athlete.dob;
    return athlete[field] ? `"${athlete[field]}"` : 'nothing';
  }

  /**
   * Sends the record with the values it was opened with. `changes` is what
   * this save means to change; every other field is sent as opened. The
   * server compares `opened` with the row under a lock and answers 409 when
   * the record has moved since. A lost answer (dropped connection, the
   * deadline, a 5xx) is not known: the record is read again and the page
   * says what it shows.
   */
  // The words for fields this person and someone else both changed, the same
  // after a 409, a lost answer and a re-read after a save: without them the
  // next save would replace the other person's value unseen.
  function bothChangedWords(both: DraftField[], athlete: RosterAthlete): string {
    if (both.length === 0) return '';
    const holds = both.map((field) => `${FIELD_LABELS[field]} now holds ${holdsWords(field, athlete)}`);
    return `You and they both changed some fields; saving again replaces what the record holds: ${holds.join('; ')}. `;
  }

  async function submitRecord(changes: Partial<OpenedValues>, successNotice: string) {
    const record = selected;
    const sentOpened = openedRef.current;
    if (!record || !sentOpened || savingRef.current) return false;
    savingRef.current = true;
    const seq = ++saveSeqRef.current;
    const athleteId = record.athlete_id;
    const athleteName = record.full_name;
    const typedAtPress = { ...draftsRef.current };
    const sent: OpenedValues = { ...sentOpened, ...changes };
    const changedFields = (Object.keys(sent) as Array<keyof OpenedValues>).filter((field) => sent[field] !== sentOpened[field]);
    setBusy(true);
    setPendingSwitch(null);
    setError('');
    setNotice('');
    // A correction of the recorded name clears the confirmed one: "now see" would be false.
    setNameOutcome(null);

    // Words land only from the newest save. When another athlete was opened
    // while it was out, the answer is still said, with this athlete's name,
    // and the form that is open now is left alone.
    const newest = () => seq === saveSeqRef.current;
    const here = () => newest() && selectedIdRef.current === athleteId;
    const away = () => newest() && selectedIdRef.current !== athleteId;

    try {
      const answer = await sendAthleteUpdate({ athlete_id: athleteId, ...sent, opened: sentOpened });

      if (answer.kind === 'refused') {
        if (here()) setError(answer.message);
        else if (away()) setError(`The change to ${athleteName} was not saved: ${answer.message}`);
        return false;
      }

      if (answer.kind === 'saved') {
        if (away()) {
          setNotice(successNotice);
          void load({ keepOnFailure: true });
          return true;
        }
        // The record now holds what was sent, even if the read below fails:
        // the next save must not be refused for this person's own change. A
        // box that still holds what was typed at the press takes the sent
        // value ("Ann " was sent as "Ann"), so it is not counted as an edit.
        if (here()) {
          setOpenedValues(sent);
          const settled = { ...draftsRef.current };
          for (const field of DRAFT_FIELDS) {
            if (settled[field] === typedAtPress[field]) settled[field] = sent[field];
          }
          setDrafts(settled);
          setConfirmingStatusChange(false);
          setNotice(successNotice);
        }
        const rows = await load({ keepOnFailure: true });
        const fresh = rows?.find((athlete) => athlete.athlete_id === athleteId);
        if (here()) {
          if (fresh) {
            const { both } = takeRecord(fresh);
            const words = bothChangedWords(both, fresh);
            if (words) setNotice(`${successNotice} Someone else has changed this record since. ${words}`);
          } else {
            setNotice(`${successNotice} The record could not be read again, so this screen may not show changes made since.`);
          }
        }
        return true;
      }

      // A 409 or a lost answer: the open question about "left the gym" or
      // "back" may now ask for the opposite of what the record says. Close it.
      if (here()) setConfirmingStatusChange(false);
      const rows = await load({ keepOnFailure: true });
      const fresh = rows?.find((athlete) => athlete.athlete_id === athleteId);

      if (away()) {
        if (answer.kind === 'conflict') {
          setError(`The change to ${athleteName} was not saved: someone changed that record since it was opened. Open it again to check.`);
        } else if (fresh && changedFields.every((field) => openedFrom(fresh)[field] === sent[field])) {
          setNotice(`It is not known whether the change to ${athleteName} answered, but the record now shows it.`);
        } else {
          setError(`It is not known whether the change to ${athleteName} saved${fresh ? ': the record does not show it yet' : ''}. Open it again to check.`);
        }
        return false;
      }
      if (!here()) return false;

      if (answer.kind === 'conflict') {
        if (!fresh) {
          setError('Someone changed this record since you opened it. Nothing was saved, and the record could not be read again. Reload the page before saving.');
          return false;
        }
        const { moved, both } = takeRecord(fresh);
        setError(
          `Someone changed this record since you opened it${moved.length ? `: ${moved.map((field) => FIELD_LABELS[field]).join(', ')}` : ''}. Nothing was saved. `
          + 'Your changes are kept, and every field you did not change now shows the record as it is. '
          + bothChangedWords(both, fresh)
          + 'Check the form, then save again if you still want this.',
        );
        return false;
      }

      // Not known. Only the fields this save changed decide what the record shows.
      if (!fresh) {
        setError('It is not known whether this saved, and the record could not be read again. Reload the page before saving again.');
        return false;
      }
      const shown = openedFrom(fresh);
      const landed = changedFields.every((field) => shown[field] === sent[field]);
      const { both } = takeRecord(fresh);
      const words = bothChangedWords(both, fresh);
      if (landed) {
        setNotice(`It is not known whether that save answered, but the record now shows your change. ${words}`.trim());
        return true;
      }
      setError(
        'It is not known whether this saved. The record does not show your change yet. Your typing is kept; '
        + (words ? `someone else also changed a field you changed. ${words}`.trim() : 'saving again is safe.'),
      );
      return false;
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  async function saveCorrection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy || !hasUnsavedEdits || !draftComplete) return;

    await submitRecord(
      {
        full_name: draftFullName.trim(),
        dob: draftDob,
        weight_class: draftWeightClass.trim(),
        gym_status: draftGymStatus,
        emergency_contact: draftEmergencyContact.trim(),
        coach_id: draftCoachId,
      },
      `${draftFullName.trim()} is saved. Their sessions, goals and reviews are untouched.`,
    );
  }

  async function toggleActive() {
    if (!selected || !opened || busy) return;

    // The opposite of what the record held when it was last read into the form.
    const deactivating = opened.active_flag;
    await submitRecord(
      { active_flag: !opened.active_flag },
      deactivating
        ? `${selected.full_name} is marked as left the gym. Everything on their record is still there.`
        : `${selected.full_name} is marked as back.`,
    );
  }

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div ref={room} className={files ? s.room : 'mx-auto w-full max-w-5xl space-y-[var(--s5)]'} data-open={files ? Boolean(selected) : undefined}>
        <header className={files ? s.top : 'mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}>
          <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
            <div>
              <p className="t-eyebrow">Athlete Records</p>
              <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Correct An Athlete Record</h1>
              <p className="t-body mt-[var(--s3)]">
                Fix anything that was typed wrong when the athlete was added, reassign their coach, and mark an
                athlete inactive when they leave the gym. Nothing here deletes anything.
              </p>
            </div>
            <div className="flex flex-wrap gap-[var(--s3)]">
              <Link href="/admin/attendance" className="btn btn--ghost">
                Attendance
              </Link>
              {/* The page's own title and menu name (OD-2026-11-19-025 build:
                  the left-the-gym note names it, one name per thing). */}
              <Link href="/admin/people" className="btn btn--ghost">
                Gym Office
              </Link>
              <BackHome />
            </div>
          </div>
        </header>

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

        <section className={files ? s.cabinet : 'frame'}>
          {files ? null : (
            <>
              <span className="rivet rivet--tl" />
              <span className="rivet rivet--tr" />
              <span className="rivet rivet--bl" />
              <span className="rivet rivet--br" />
            </>
          )}
          <div className={files ? undefined : 'frame-in mat-leather space-y-[var(--s4)] p-[var(--s5)]'}>
          {files
            ? <div className={s.label} data-paper><h2>Choose an athlete</h2></div>
            : <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Choose an athlete</h2>}

          {rosterLoad === 'loading' ? (
            <p className={files ? s.note : 't-body'} data-paper={files ? true : undefined}>Loading your athlete records...</p>
          ) : rosterLoad === 'unavailable' ? (
            <div className={files ? s.note : 'space-y-[var(--s3)]'} data-paper={files ? true : undefined}>
              <p className="text-[length:var(--t-sm)] font-semibold text-[color:var(--restricted-ink)]">
                ▲ Your athlete records could not be read. That is a problem reaching the app, not a sign that your gym
                has none, so nothing is listed below.
              </p>
              <button
                type="button"
                onClick={() => void load()}
                className="btn btn--ghost"
              >
                Try Again
              </button>
            </div>
          ) : roster.length === 0 ? (
            <p className={files ? s.note : 't-body'} data-paper={files ? true : undefined}>
              There are no athlete records in your gym yet. Add one on Gym Office first.
            </p>
          ) : (
            <>
              {rosterStale && (
                <p role="status" className={files ? `${s.note} ${s.warned}` : 'rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] font-semibold text-[color:var(--restricted-ink)]'} data-paper={files ? true : undefined}>
                  ▲ The athlete list could not be read again. It shows what was read before, and may miss changes made since.
                </p>
              )}
              {unreadableRows > 0 && (
                <p className={files ? `${s.note} ${s.warned}` : 'rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] font-semibold text-[color:var(--restricted-ink)]'} data-paper={files ? true : undefined}>
                  ▲ {unreadableRows} record{unreadableRows === 1 ? '' : 's'} could not be read and {unreadableRows === 1 ? 'is' : 'are'} not
                  listed below. They still exist — this screen cannot correct them.
                </p>
              )}

              <div className={files ? `field ${s.find}` : 'field'}>
                <label htmlFor="athlete-filter" className="t-label">
                  Find an athlete
                </label>
                <input
                  id="athlete-filter"
                  type="search"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Name or record ID"
                  className="input"
                />
              </div>

              {visibleRoster.length === 0 ? (
                <p className={files ? s.note : 't-body'} data-paper={files ? true : undefined}>
                  No athlete matches “{filter.trim()}”. All {roster.length} records are still there — clear the box to
                  see them.
                </p>
              ) : (
                <ul className={files ? s.drawer : 'divide-y divide-[color:var(--hide-700)] overflow-hidden rounded-[var(--r-md)] border border-[color:var(--hide-700)]'}>
                  {visibleRoster.map((athlete) => {
                    const attendanceRate = attendanceRateByAthlete[athlete.athlete_id];
                    return (
                    <li
                      key={athlete.athlete_id}
                      data-paper={files ? true : undefined}
                      className={files
                        ? [s.folder, selectedId === athlete.athlete_id ? s.out : '', athlete.active_flag ? '' : s.gone].filter(Boolean).join(' ')
                        : 'flex flex-wrap items-center justify-between gap-[var(--s3)] px-[var(--s4)] py-[var(--s3)]'}
                    >
                      <div className={files ? s.front : 'min-w-0 flex-1'}>
                        <p className={files ? s.tab : 'truncate text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]'}>{athlete.full_name}</p>
                        <p className={files ? s.line : 't-data mt-[var(--s2)] text-[color:var(--bone-400)]'}>
                          {athlete.athlete_id} · born {formatCalendarDay(athlete.dob.slice(0, 10))} · {coachNameFor(athlete.coach_id)}
                          {typeof attendanceRate === 'number' && (
                            <> · attendance {Math.round(attendanceRate * 100)}%</>
                          )}
                        </p>
                        {/* Left the gym is an office state, not a medical stop:
                            the administrative rung, not --locked (UXB-10). */}
                        {!athlete.active_flag && (
                          <p className={files ? s.line : 'mt-[var(--s2)]'}>
                            <span className="badge badge--filed"><i>◌</i>Left the gym</span>
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => requestRecord(athlete)}
                        className={`shrink-0 ${selectedId === athlete.athlete_id ? 'btn' : 'btn btn--ghost'}`}
                      >
                        {selectedId === athlete.athlete_id ? 'Editing' : 'Correct Record'}
                      </button>
                      {pendingSwitch?.athlete_id === athlete.athlete_id && selected && (
                        <div ref={files ? intoSight : undefined} className={files ? s.asked : 'w-full space-y-[var(--s2)]'} role="alert">
                          <p className="t-body">Discard changes to {selected.full_name}?</p>
                          <div className="flex flex-wrap gap-[var(--s2)]">
                            <button type="button" onClick={() => openRecord(athlete)} className="btn">
                              Discard and open {athlete.full_name}
                            </button>
                            <button type="button" onClick={() => setPendingSwitch(null)} className="btn btn--ghost">
                              Keep editing
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
          </div>
        </section>

        {selected && (
          <OpenFile files={files} name={selected.full_name}>
            {/* CT-15: the authoritative emergency contact record, shown
                separately from -- and above -- the free-text note this form
                corrects below. Structured contacts are the record; the note
                is a note. This section is read-only: adding or correcting a
                structured contact happens through intake review, not here --
                a full CRUD surface for pilot.emergency_contacts is a larger
                change than relabeling this page, and is not built by this
                fix. */}
            <section data-kept="" className="mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
              <div>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Emergency Contacts on File</h2>
                <p className="t-body mt-[var(--s3)]">
                  The verified, structured record — name, relationship, and phone number, entered through intake
                  review. This is what an emergency read should trust, not the note below.
                </p>
              </div>

              {emergencyContactsLoad === 'loading' && (
                <p className="t-muted">Loading...</p>
              )}

              {/* role="status" (polite), not role="alert" (assertive): the
                  banners above the form report a transient result of an
                  action just taken and interrupt correctly. These describe a
                  standing fact about the record itself, present for as long
                  as it is true rather than as a one-time announcement, so an
                  assistive-tech user should be able to read it without a
                  save-error alert competing with it for the same live
                  region. */}
              {emergencyContactsLoad === 'unavailable' && (
                <div role="status" className="alert alert--warning">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-msg">
                      The structured emergency contact record could not be read right now. This does not mean none
                      exists — try again before treating the note below as the only information on file.
                    </p>
                  </div>
                </div>
              )}

              {emergencyContactsLoad === 'loaded' && emergencyContacts.length === 0 && (
                <div role="status" className="alert alert--warning">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-title">No structured emergency contact on file</p>
                    <p className="alert-msg">
                      The free-text note below is the only emergency contact information recorded for{' '}
                      {selected.full_name}. Treat it with the same urgency, but it has not been entered as a
                      verified record.
                    </p>
                  </div>
                </div>
              )}

              {emergencyContactsLoad === 'loaded' && emergencyContacts.length > 0 && (
                <ul className="space-y-[var(--s3)]">
                  {emergencyContacts.map((contact) => (
                    <li
                      key={contact.contact_id}
                      className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]"
                    >
                      <p className="t-label">
                        {contact.full_name}
                        {contact.is_primary && (
                          <span className="text-[color:var(--bone-400)]"> — Primary</span>
                        )}
                      </p>
                      <p className="t-body mt-[var(--s2)]">
                        {contact.relationship_to_athlete || 'Relationship not recorded'} · {contact.phone}
                        {contact.email ? ` · ${contact.email}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <form data-kept="" onSubmit={saveCorrection} className="mat-leather space-y-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
              <div>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>{selected.full_name}</h2>
                <p className="t-data mt-[var(--s2)] text-[color:var(--bone-400)]">Record ID {selected.athlete_id}</p>
                <p className="t-body mt-[var(--s3)]">
                  The record ID is permanent — every session, goal and review hangs off it, so it cannot be changed
                  here. Everything else can.
                </p>
              </div>

              <div className="field">
                <label htmlFor="correct-full-name" className="t-label">
                  Full name
                </label>
                <input
                  id="correct-full-name"
                  type="text"
                  required
                  value={draftFullName}
                  onChange={(event) => setDraft('full_name', event.target.value)}
                  className="input"
                />
              </div>

              <div className="grid gap-[var(--s4)] sm:grid-cols-2">
                <div className="field">
                  <label htmlFor="correct-dob" className="t-label">
                    Date of birth
                  </label>
                  <input
                    id="correct-dob"
                    type="date"
                    required
                    value={draftDob}
                    onChange={(event) => setDraft('dob', event.target.value)}
                    className="input"
                  />
                  <p className="t-muted mt-[var(--s2)]">Currently stored as {formatCalendarDay(selected.dob.slice(0, 10))}.</p>
                </div>

                <div className="field">
                  <label htmlFor="correct-weight-class" className="t-label">
                    Weight class
                  </label>
                  <input
                    id="correct-weight-class"
                    type="text"
                    required
                    value={draftWeightClass}
                    onChange={(event) => setDraft('weight_class', event.target.value)}
                    className="input"
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="correct-gym-status" className="t-label">
                  Status in the gym
                </label>
                <select
                  id="correct-gym-status"
                  required
                  value={draftGymStatus}
                  onChange={(event) => setDraft('gym_status', event.target.value)}
                  className="select"
                >
                  {/* A stored value outside the documented vocabulary is kept
                      as an option rather than replaced, so opening a record
                      never silently rewrites it on the next save. */}
                  {!GYM_STATUS_OPTIONS.some((option) => option.value === selected.gym_status) && (
                    <option value={selected.gym_status}>{selected.gym_status} (as stored)</option>
                  )}
                  {GYM_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="correct-emergency-contact" className="t-label">
                  Emergency contact note
                </label>
                <p className="t-muted mb-[var(--s2)]">
                  A free-text note, not the emergency contact record — see &quot;Emergency Contacts on File&quot;
                  above for the verified name, relationship and phone number.
                </p>
                <input
                  id="correct-emergency-contact"
                  type="text"
                  required
                  value={draftEmergencyContact}
                  onChange={(event) => setDraft('emergency_contact', event.target.value)}
                  className="input"
                />
              </div>

              <div className="field">
                <label htmlFor="correct-coach" className="t-label">
                  Coach
                </label>
                <p className="t-muted mb-[var(--s2)]">
                  {coachesAvailable
                    ? 'A coach only sees the athletes assigned to them, so moving an athlete here moves what their old coach can read.'
                    : 'Your coach list could not be read, so the only choice offered is the coach already on this record. Everything else on this form still saves.'}
                </p>
                <select
                  id="correct-coach"
                  required
                  value={draftCoachId}
                  onChange={(event) => setDraft('coach_id', event.target.value)}
                  disabled={!coachesAvailable}
                  className="select disabled:opacity-70"
                >
                  {coachChoices.map((coach) => (
                    <option key={coach.account_id} value={coach.account_id}>
                      {coachOptionLabel.get(coach.account_id) ?? 'coach name not available'}
                    </option>
                  ))}
                </select>
              </div>

              {/* aria-disabled, not disabled: a pressed button that turns
                  disabled (saving, then "Nothing To Save") drops the focus to
                  the top of the page. saveCorrection guards all three. */}
              <button
                type="submit"
                aria-disabled={busy || !hasUnsavedEdits || !draftComplete}
                className="btn w-full"
              >
                {busy ? 'Saving...' : hasUnsavedEdits ? 'Save Correction' : 'Nothing To Save'}
              </button>
              {hasUnsavedEdits && (
                <button type="button" onClick={() => { if (!busy) discardEdits(); }} aria-disabled={busy} className="btn btn--ghost w-full">
                  Discard changes
                </button>
              )}
            </form>

            <NameForFamiliesField
              key={JSON.stringify([selected.athlete_id, selected.full_name])}
              athleteId={selected.athlete_id}
              recordedName={selected.full_name}
              confirmedName={selected.name_for_families}
              confirmedAt={selected.name_for_families_confirmed_at}
              outcome={shownNameOutcome}
              onOutcome={takeNameOutcome}
            />

            {/* Lane FU2: what the gym's coaches wrote about this athlete,
                for the organization admin (OD-2026-10-10-004 ruling 4). Keyed
                by athlete so nothing read for one athlete shows under another. */}
            <AdminAthleteCoachNotes
              key={`coach-notes-${selected.athlete_id}`}
              athleteId={selected.athlete_id}
              athleteName={selected.full_name}
            />

            <section data-kept="" className="mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
              <div>
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>
                  {openActive ? 'This athlete has left the gym' : 'This athlete is back'}
                </h2>
                <p className="t-body mt-[var(--s3)]">
                  {openActive
                    ? 'Marking them as left keeps their whole record — every session, goal, review and pain report stays exactly where it is. It can be undone here at any time.'
                    : 'This athlete is marked as left the gym. Marking them as back puts them on the roster as they were.'}
                </p>
                <p className="t-body mt-[var(--s3)]">
                  Two things it does not do: it does not switch off their sign-in, and it does not take them off their
                  coach&apos;s lists, though some lists, such as Stopped Coming and Attendance, leave out anyone
                  marked as left. To switch their sign-in off, use Deactivate on Gym Office; Reactivate there turns
                  it back on.
                </p>
              </div>

              {hasUnsavedEdits ? (
                <p className="mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--bone-300)]">
                  Save or discard the corrections above first — this button writes the record as it is stored now, not
                  as the form currently reads.
                </p>
              ) : confirmingStatusChange ? (
                <div className="space-y-[var(--s3)]">
                  <p className="text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]">
                    {openActive
                      ? `Mark ${selected.full_name} as left the gym?`
                      : `Mark ${selected.full_name} as back?`}
                  </p>
                  <div className="flex flex-wrap gap-[var(--s3)]">
                    <button
                      type="button"
                      aria-disabled={busy}
                      onClick={() => void toggleActive()}
                      className="btn flex-1"
                    >
                      {busy ? 'Saving...' : openActive ? 'Yes, mark as left' : 'Yes, mark as back'}
                    </button>
                    <button
                      type="button"
                      aria-disabled={busy}
                      onClick={() => { if (!busy) setConfirmingStatusChange(false); }}
                      className="btn btn--ghost flex-1"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingStatusChange(true)}
                  className="btn btn--ghost w-full"
                >
                  {/* Not "Deactivate": on Gym Office that word switches a sign-in off,
                      and this does not (UXB-26). */}
                  {openActive ? 'Mark as left the gym' : 'Mark as back'}
                </button>
              )}
            </section>
          </OpenFile>
        )}

        {/* Who Trains On What, moved here from the foot of the Capabilities
            Overview tab (lane AS-10, AS10-4; app scrub OFF-13; Overwatch Q8 A).
            This console renders only for the gym's own admin, the role the
            track-assignments route admits. */}
        {files ? <div className={s.tracks}><TrackAssignmentControl canAssign /></div> : <TrackAssignmentControl canAssign />}
      </div>
    </main>
  );
}

function AthleteRecordsRoleSwitch() {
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

  return <AthleteRecordsConsoleContent />;
}

export default function AthleteRecordsPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <AthleteRecordsRoleSwitch />
    </RoleSessionGate>
  );
}
