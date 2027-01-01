'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime, gymDayIso } from '@/src/lib/gymTime';
import { MEDICAL_RESTRICTION_SOURCE_WORDS } from '@/src/lib/medicalRestrictionWords';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import { RestrictedMark } from '@/components/MedicalRestrictionNotice';
import { type RecheckOutcome, recheckLine } from '@/components/saveFailureWords';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';

// USA Boxing medical restrictions, the staff record (Backbone P22, lane P22a).
// Rendered on Athlete Safety (/coach/athlete-safety; the old page
// /coach/medical-restrictions opens that section), never on the Sports
// Medicine clearance board: that board's 2026-08-15 rule is "clearance and holds
// only, never diagnoses or clinical detail", and Jason has twice put records of
// this kind on their own page linked from it (OD-2026-10-04-001, the injury
// log; OD-2026-10-04-017, the sparring cap editor).
//
// ONE ATHLETE (lane AS-5). Given `athleteId`, the panel shows that athlete and
// offers no member picker of its own: the page has already chosen. The page
// remounts it (a key) for another athlete, so nothing of one shows under another.
//
// WHO SEES WHAT. This is the staff view: the roles that may write a restriction
// (a coach of this gym, organization_admin, admin; Overwatch's approved design,
// "staff: full row") see the whole record -- source, loss of consciousness,
// dates, note, incident link, release and LBC dates, and whether it was marked
// entered in error, with the reason. The member and their parent never reach
// this page or its route; what they see is a separate, narrower view (OW25-06
// A: on file, minimum end date, release needed).
//
// It reimplements NO authorization. The route decides standing, the roles that
// may void, the set-once rule and every date check; this sends the form and
// shows what the server answered. The void control is hidden from a coach only
// because the route would refuse it.

interface RosterAthlete {
  athlete_id: string;
  full_name?: string;
}

export type RestrictionState = 'voided' | 'not_started' | 'in_force' | 'release_needed' | 'lifted';

interface StaffRestriction {
  restriction_id: string;
  athlete_id: string;
  start_date: string;
  minimum_end_date: string;
  release_signed_on: string | null;
  lbc_informed_on: string | null;
  source: string;
  loss_of_consciousness: string;
  linked_incident_id: string | null;
  note: string;
  voided_at: string | null;
  void_reason: string | null;
  state: RestrictionState;
}

// The issuer words are shared with the bout records panel (lane BB2-FU, FU-4).
const SOURCES: ReadonlyArray<{ value: string; label: string }> = MEDICAL_RESTRICTION_SOURCE_WORDS
  .map(([value, label]) => ({ value, label }));

const LOC_VALUES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'under_1_min', label: 'Under 1 minute' },
  { value: 'over_1_min', label: 'Over 1 minute' },
  { value: 'unknown', label: 'Unknown' },
];

export const STATE_WORDS: Record<RestrictionState, string> = {
  in_force: 'In force',
  release_needed: 'In force — release needed',
  not_started: 'Starts later',
  lifted: 'Lifted — release on file',
  voided: 'Marked entered in error',
};

// NOTHING PRE-PICKED (Jason's card OW25-36 "A: 'Choose…', Save asks for both
// (Recommended)"). Source and Loss of consciousness start empty, at "Choose…",
// and Save refuses until both are chosen. A pre-picked "None" saved an answer
// nobody gave whenever a coach skipped the field. The route refuses a missing
// value too (requiredEnum in the route), and the columns have no default.
const EMPTY_RECORD = {
  source: '',
  loss_of_consciousness: '',
  start_date: '',
  minimum_end_date: '',
  linked_incident_id: '',
  note: '',
};

// GYM-FLOOR SIZE (OD-2026-11-17-009 ruling 4, OW25-37 A). The route's layout
// marks the page kiosk, which lifts .btn, .t-body and .t-label. Three things it
// does not reach are sized here: .input/.select/.textarea (an unlayered 46px
// that outranks the layered kiosk floor, so each wears input--kiosk, as
// Workout templates does), and .alert-title/.alert-msg/.working (unlayered
// fixed sizes; only an inline size outranks them).
const KIOSK_TEXT = { fontSize: 'var(--t-md)' } as const;
// .alert-title's `font` shorthand also sets line-height 1, which crowds a wrapped 19.1px title.
const KIOSK_TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;

// The states in which the restriction is in force (the gate refuses sparring):
// these carry the Restricted mark (OD-2026-11-17-009 ruling 5, OW25-38 A).
export const IN_FORCE_STATES: ReadonlySet<RestrictionState> = new Set(['in_force', 'release_needed']);

/** Rows the server sent that this screen could not show, said as a count (never dropped silently). */
function hiddenWords(count: number): string {
  return count === 1 ? '1 record could not be shown.' : `${count} records could not be shown.`;
}

function labelFor(options: ReadonlyArray<{ value: string; label: string }>, value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

/** 'YYYY-MM-DD' as M/D/YYYY, read as a calendar day (never through a time zone). */
export function dayWords(day: string | null): string {
  if (!day) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

export function isStaffRestriction(value: unknown): value is StaffRestriction {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.restriction_id === 'string'
    && typeof row.athlete_id === 'string'
    && typeof row.start_date === 'string'
    && typeof row.minimum_end_date === 'string'
    && typeof row.source === 'string'
    && typeof row.loss_of_consciousness === 'string'
    && typeof row.state === 'string'
    && row.state in STATE_WORDS;
}

/** One Save of a restriction entry: the fields the server compares for its key, as the route stores them. */
type SentRecord = Pick<StaffRestriction, 'source' | 'loss_of_consciousness' | 'start_date' | 'minimum_end_date' | 'linked_incident_id' | 'note'>;

function sentOf(form: typeof EMPTY_RECORD): SentRecord {
  return {
    source: form.source,
    loss_of_consciousness: form.loss_of_consciousness,
    start_date: form.start_date,
    minimum_end_date: form.minimum_end_date,
    linked_incident_id: form.linked_incident_id.trim() || null,
    note: form.note.trim(),
  };
}

/** An incident id typed in capitals is stored in lower case (gymReferences.ts), so its case is not a difference. */
function sameRecord(a: SentRecord, b: SentRecord): boolean {
  return a.source === b.source && a.loss_of_consciousness === b.loss_of_consciousness
    && a.start_date === b.start_date && a.minimum_end_date === b.minimum_end_date
    && (a.linked_incident_id || '').toLowerCase() === (b.linked_incident_id || '').toLowerCase() && (a.note || '') === (b.note || '');
}

/** The row is what was sent, less the incident id: the server leaves out one that is not this gym's. */
function leftOut(sent: SentRecord, row: SentRecord): boolean {
  return Boolean(sent.linked_incident_id) && !row.linked_incident_id && sameRecord({ ...sent, linked_incident_id: null }, row);
}

/** An earlier Save of this entry is what saved, and the form was changed after it (OVERWATCH 7399446355). */
const SAVED_NOT_CHANGE = 'The connection dropped, and the screen checked again: the restriction record saved as an earlier Save sent it. The change made after that was not saved.';

/** What each write is called in its own recheck line, so two lines never name the same thing. */
const WRITE_WORDS: Record<string, string> = {
  record: 'the restriction record',
  release: 'the release date',
  lbc_informed: 'the LBC date',
  void: 'the entered-in-error mark',
};
/** Only when the server's own answer says so: it kept the restriction and left out an incident id that is not this gym's. */
const SAVED_WITHOUT_INCIDENT = 'The restriction saved without the incident id: no incident in this gym has that id.';
/** What the list read again shows, and no more: not why the id is missing, nor which id. */
const LISTED_WITHOUT_INCIDENT = 'The list shows this new restriction, without an incident id.';
/** Lines that say a write saved: the "Not saved" stamp does not head a status line made only of these. */
const SAVED_LINES: ReadonlySet<string> = new Set([...Object.values(WRITE_WORDS).map((words) => recheckLine(words, 'saved')), SAVED_WITHOUT_INCIDENT, LISTED_WITHOUT_INCIDENT]);

export default function MedicalRestrictionsPanel({
  athletes = [],
  athleteId: chosenAthlete,
  onBusy,
}: {
  athletes?: readonly RosterAthlete[];
  athleteId?: string;
  /** Told when a save, date or void starts and ends, so the page can lock its own athlete pick. */
  onBusy?: (busy: boolean) => void;
}) {
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  // The client session names a gym admin 'admin' (ClubRole); the route admits
  // organization_admin and admin to void and refuses everyone else.
  const viewerCanVoid = session?.role === 'admin';

  // Given by the page, the athlete is the page's: read and written for the
  // same one, whatever the panel's own state. Otherwise its picker chooses.
  const [pickedAthlete, setPickedAthlete] = useState('');
  const athleteId = chosenAthlete ?? pickedAthlete;
  const [rows, setRows] = useState<StaffRestriction[] | null>(null);
  // Rows the server sent that failed the shape check. Counted, so the screen
  // never reads "No medical restriction on file" while one exists (P2).
  const [hiddenCount, setHiddenCount] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  // When the list on screen was last read, once a background re-read of it
  // failed (31B-F7): the list stays, and this says how old it is.
  const [staleSince, setStaleSince] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [record, setRecord] = useState(EMPTY_RECORD);
  const [dates, setDates] = useState<Record<string, string>>({});
  // The athlete the panel is showing NOW. A read that comes back after the
  // coach picked someone else must not paint that other child's list.
  const shownFor = useRef('');
  /* ONE ENTRY, ONE RESTRICTION (P3, OD-2026-11-19-009 "Failed saves"). The key of
     the restriction entry in the record form: made on its first Save, sent on every
     Save of it, so a press after a save whose answer was lost is answered with the
     restriction the first one recorded instead of recording it twice
     (medicalRestrictions.ts). Page memory only, never stored on the device.
     Dropped once the record is confirmed saved -- also when a later read of the
     list shows it there -- and whenever a new entry starts: another athlete, or
     the form closed. */
  const recordKey = useRef<{
    athleteId: string;
    key: string | null;
    /** The list at the entry's first Save, and what each Save of it sent: a new row matching one is the entry saved. */
    before: ReadonlySet<string> | null;
    sent: SentRecord[];
  } | null>(null);

  // The gym day the server worked the shown states out on (the route sends it as `today`).
  const readOnDay = useRef<string | null>(null);
  /* ONLY THE NEWEST READ PAINTS (31B-F7). Every read takes the next number; one
     that lands after a later read started -- a background re-read begun before
     a save, landing after the save's own re-read -- paints nothing, so an older
     list (or "No medical restriction on file") never covers a newer one. */
  const readSeq = useRef(0);
  // When the list on screen was read, by this device's clock; null while no read list is on screen.
  const listReadAt = useRef<string | null>(null);
  /** `quiet`: a re-read of the athlete already shown, which keeps the list on screen until it answers. */
  const read = useCallback(async (forAthlete: string, quiet = false): Promise<StaffRestriction[] | null> => {
    shownFor.current = forAthlete;
    const seq = ++readSeq.current;
    const current = () => readSeq.current === seq && shownFor.current === forAthlete;
    if (!quiet) {
      setRows(null);
      setHiddenCount(0);
      setReadError(null);
      setStaleSince(null);
      readOnDay.current = null;
      listReadAt.current = null;
    }
    if (!forAthlete) return null;
    /* A background re-read that did not get through -- the connection, or the
       server failing (5xx) -- keeps the list it would have replaced and says when
       that list was read (31B-F7). A refusal (signed out, not staff, not this
       athlete's gym: 401, 403, 404) clears the list as before: the viewer may no
       longer read it. Any other failed read -- the first one, or the re-read
       after a save -- says "Not read": its list is gone, and an older one must
       not stand as if current. */
    const failed = (words: string, status?: number) => {
      const unreached = status === undefined || status >= 500;
      if (quiet && unreached && listReadAt.current) setStaleSince(listReadAt.current);
      else {
        setReadError(words);
        setStaleSince(null);
      }
    };
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/medical-restrictions?athlete_id=${encodeURIComponent(forAthlete)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string; restrictions?: unknown; today?: unknown };
      if (!current()) return null;
      if (!response.ok || !Array.isArray(payload.restrictions)) {
        failed(refusalWords({ error: payload.error, status: response.status }), response.ok ? 500 : response.status);
        return null;
      }
      const shown = payload.restrictions.filter(isStaffRestriction);
      readOnDay.current = typeof payload.today === 'string' ? payload.today : null;
      listReadAt.current = new Date().toISOString();
      setReadError(null);
      setStaleSince(null);
      setHiddenCount(payload.restrictions.length - shown.length);
      setRows(shown);
      // Said only when no row failed the shape check: a row hidden from this
      // list could be the one that was just written.
      return payload.restrictions.length === shown.length ? shown : null;
    } catch {
      if (current()) failed('The medical restrictions could not be read. Nothing is shown as clear because of it.');
      return null;
    }
  }, []);

  // The athlete the page chose: read, and start with nothing half-written. The
  // read is the outside system this effect keeps in step with.
  useEffect(() => {
    if (chosenAthlete === undefined) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    recordKey.current = null;
    setRefusal(null);
    setRecordOpen(false);
    setRecord(EMPTY_RECORD);
    setDates({});
    if (chosenAthlete) void read(chosenAthlete);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [chosenAthlete, read]);

  // The page's own athlete pick is locked while a write is out, as this
  // panel's picker is; and let go if the panel leaves mid-write.
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);

  /* THE STATE ON TODAY'S GYM DAY (RESTRICT-1, 4D-F6). The route works each
     row's state out on the gym day it reads, so a panel left open across a
     start date or a minimum end date kept "Starts later" or "In force" after
     the day had moved on. The panel reads the list again, quietly, once the
     gym day is past the day the server read it on (looked at every minute),
     and whenever the window comes back into focus. The server's day stays the
     authority: a device clock that is wrong only makes the re-read early or
     late, never draws a state the server did not send; while the two days
     differ it reads at most once every ten minutes. Not while a save is out:
     its own re-read answers for it. */
  useEffect(() => {
    if (!athleteId || busy) return;
    let lastTry = 0;
    const again = () => {
      lastTry = Date.now();
      void read(athleteId, true);
    };
    const tick = window.setInterval(() => {
      const day = gymDayIso();
      if (day && readOnDay.current && day > readOnDay.current && Date.now() - lastTry >= 10 * 60_000) again();
    }, 60_000);
    window.addEventListener('focus', again);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('focus', again);
    };
  }, [athleteId, busy, read]);

  const chooseAthlete = (next: string) => {
    setPickedAthlete(next);
    recordKey.current = null;
    setRefusal(null);
    setRecordOpen(false);
    setRecord(EMPTY_RECORD);
    setDates({});
    void read(next);
  };

  /** `landed` reads the re-read list and says saved, not_saved or unknown. It is
      used only when a write got no usable answer (SAVEFAIL-2 P2). `reusedLine` is
      what a record's REUSED answer says, when the form changed after an earlier Save. */
  const post = async (
    body: Record<string, unknown>,
    landed: (after: StaffRestriction[], before: StaffRestriction[]) => RecheckOutcome,
    reusedLine?: string,
  ): Promise<boolean> => {
    setBusy(true);
    setRefusal(null);
    const forAthlete = athleteId;
    const before = rows;
    let dropped = false;
    let unread = false;
    let ok = false;
    let reused = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/medical-restrictions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: unknown };
        // This entry's own key has already recorded a restriction: the key is this
        // entry's alone, so an earlier Save of it landed though its answer was lost,
        // with what the form held then. That is a confirmed save, as
        // SessionStaffNotesPanel takes its own key's refusal; the list read below
        // shows the restriction as it was recorded. If the form changed after an
        // earlier Save, that change did not save, and the line says so.
        if (body.action === 'record' && payload.code === 'MEDICAL_RESTRICTION_REQUEST_KEY_REUSED') {
          reused = true;
          if (shownFor.current === forAthlete) setRefusal(reusedLine ?? recheckLine('the restriction record', 'saved'));
          return true;
        }
        if (shownFor.current === forAthlete) setRefusal(refusalWords({ error: payload.error, status: response.status }));
        return false;
      }
      ok = true;
      if (body.linked_incident_id) {
        const answer = (await response.json().catch(() => null)) as { dropped?: unknown } | null;
        const left = Array.isArray(answer?.dropped) && answer.dropped.includes('linked_incident_id');
        if (left && shownFor.current === forAthlete) setRefusal(SAVED_WITHOUT_INCIDENT);
        // Saved, but the answer's words were lost: the list read below says whether the id was kept.
        unread = !answer;
      }
    } catch {
      // Not known either way: the re-read below decides what is said.
      dropped = true;
    } finally {
      // Re-read so the list on screen is what the server says, never what this
      // form assumed -- but only while the same member is still shown. The
      // member picker is also locked while a save runs; this covers the rest.
      // Everything stays locked until that read lands, so an earlier write's
      // re-read can never answer for a later Save, and the form cannot change
      // under it.
      if (shownFor.current === forAthlete) {
        const after = await read(forAthlete);
        if (dropped && shownFor.current === forAthlete) {
          let outcome: RecheckOutcome = 'unknown';
          if (after && before) outcome = landed(after, before);
          setRefusal(recheckLine(WRITE_WORDS[String(body.action)] ?? 'the restriction record', outcome));
          ok = outcome === 'saved';
        }
        // Any later read that lists the entry sent under the kept key -- after a
        // release, LBC date or void on another row too -- is a confirmed save of
        // it: the entry ends and the form closes, said as saved, or with the
        // change in the form said not saved. A record answered ok or REUSED is
        // settled already; a record's own re-read is decided here too.
        const kept = recordKey.current;
        const settled = body.action === 'record' && ((ok && !dropped) || reused);
        const known = kept?.before ?? (body.action === 'record' && before ? new Set(before.map((r) => r.restriction_id)) : null);
        if (after && known && kept?.athleteId === forAthlete && shownFor.current === forAthlete) {
          const added = after.filter((r) => !known.has(r.restriction_id));
          const form = sentOf(record);
          // A row that holds all of what was sent comes first; one without the incident id is the entry only when there is none.
          const exact = added.find((r) => kept.sent.some((s) => sameRecord(s, r)));
          const saved = exact ?? added.find((r) => kept.sent.some((s) => leftOut(s, r)));
          if (!settled && saved) {
            recordKey.current = null;
            setRecordOpen(false);
            setRecord(EMPTY_RECORD);
            const line = sameRecord(saved, form) ? recheckLine('the restriction record', 'saved')
              : exact ? SAVED_NOT_CHANGE
                : leftOut(form, saved) ? LISTED_WITHOUT_INCIDENT : `${SAVED_NOT_CHANGE} ${LISTED_WITHOUT_INCIDENT}`;
            setRefusal((shown) => (shown && shown !== line && body.action !== 'record' ? `${shown} ${line}` : line));
          }
          if (unread && !added.some((r) => sameRecord(form, r)) && added.some((r) => leftOut(form, r))) setRefusal(LISTED_WITHOUT_INCIDENT);
          if (reused && !exact && saved) setRefusal((shown) => `${shown} ${LISTED_WITHOUT_INCIDENT}`);
        }
      }
      setBusy(false);
    }
    return ok;
  };

  const submitRecord = async () => {
    if (!record.source || !record.loss_of_consciousness) {
      setRefusal('Choose a Source and a Loss of consciousness answer; Save needs both.');
      return;
    }
    if (!record.start_date || !record.minimum_end_date) {
      setRefusal('Enter the start date and the minimum end date.');
      return;
    }
    if (recordKey.current?.athleteId !== athleteId) {
      recordKey.current = {
        athleteId,
        key: typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null,
        before: rows ? new Set(rows.map((r) => r.restriction_id)) : null,
        sent: [],
      };
    }
    const entry = sentOf(record);
    const { key, sent } = recordKey.current;
    // Changed since an earlier Save of this entry: then a REUSED answer means that
    // earlier Save is what saved (the same send would have been answered as a
    // replay), so this change did not. Every earlier Save counts, not only the
    // first: a change made and then undone still leaves a changed one saved.
    const changed = sent.some((s) => !sameRecord(s, entry));
    sent.push(entry);
    const saved = await post({
      action: 'record',
      athlete_id: athleteId,
      source: entry.source,
      loss_of_consciousness: entry.loss_of_consciousness,
      start_date: entry.start_date,
      minimum_end_date: entry.minimum_end_date,
      ...(entry.linked_incident_id ? { linked_incident_id: entry.linked_incident_id } : {}),
      ...(entry.note ? { note: entry.note } : {}),
      ...(key ? { request_key: key } : {}),
    }, (after, before) => {
      const known = new Set(before.map((r) => r.restriction_id));
      const added = after.filter((r) => !known.has(r.restriction_id));
      if (added.some((r) => sent.some((s) => sameRecord(s, r)))) return 'saved';
      // "Did not save" only when nothing new is on the list at all.
      return added.length === 0 ? 'not_saved' : 'unknown';
    }, changed ? SAVED_NOT_CHANGE : undefined);
    if (saved) {
      recordKey.current = null;
      setRecordOpen(false);
      setRecord(EMPTY_RECORD);
    }
  };

  const dateKey = (restrictionId: string, field: string) => `${restrictionId}:${field}`;

  const submitDate = async (restrictionId: string, action: 'release' | 'lbc_informed') => {
    const field = action === 'release' ? 'release_signed_on' : 'lbc_informed_on';
    const value = dates[dateKey(restrictionId, field)] ?? '';
    if (!value) {
      setRefusal('Enter the date first.');
      return;
    }
    await post(
      { action, restriction_id: restrictionId, [field]: value },
      (after) => {
        const row = after.find((r) => r.restriction_id === restrictionId);
        const stored = row ? (action === 'release' ? row.release_signed_on : row.lbc_informed_on) : undefined;
        if (stored === value) return 'saved';
        // A date still empty is a write that did not land; a different date is not ours to call.
        return row && stored === null ? 'not_saved' : 'unknown';
      },
    );
  };

  const submitVoid = async (restrictionId: string) => {
    const reason = (dates[dateKey(restrictionId, 'void_reason')] ?? '').trim();
    if (!reason) {
      setRefusal('Say why this record was entered in error.');
      return;
    }
    await post(
      { action: 'void', restriction_id: restrictionId, reason },
      (after) => {
        const row = after.find((r) => r.restriction_id === restrictionId);
        if (row && row.voided_at !== null) return 'saved';
        return row ? 'not_saved' : 'unknown';
      },
    );
  };

  return (
    <section className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)]" data-kept="" aria-label="Medical restrictions">
      <p className="t-body">
        A restriction applies from its start date until its minimum end date has passed and the date the
        physician&apos;s release was signed is on file. Record that date here once it is signed; nothing else ends
        it. A record entered against the wrong member or with wrong dates is marked entered in error by a gym admin,
        and kept.
      </p>

      {chosenAthlete === undefined ? (
        <div className="field mt-[var(--s3)]">
          <label className="t-label" htmlFor="medical-restrictions-athlete">Athlete</label>
          <select
            id="medical-restrictions-athlete"
            className="select input--kiosk"
            value={athleteId}
            // Locked while a save, date or void is in flight, so its answer and
            // re-read can only ever belong to the member on screen.
            disabled={busy}
            aria-busy={busy}
            onChange={(event) => chooseAthlete(event.target.value)}
          >
            <option value="">Choose an athlete</option>
            {athletes.map((athlete) => (
              <option key={athlete.athlete_id} value={athlete.athlete_id}>
                {athlete.full_name || athlete.athlete_id}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {athleteId ? (
        <div className="mt-[var(--s3)]">
          {/* Above the list, so it is read before any row looks like the whole record. */}
          {rows !== null && !readError && staleSince ? (
            <p className="t-body mb-[var(--s3)]" role="status" style={KIOSK_TEXT} data-testid="medical-restrictions-stale">
              The list could not be read again. This is the list as last read on {formatGymDateTime(staleSince) ?? 'an earlier read'}.
            </p>
          ) : null}
          {rows !== null && !readError && hiddenCount > 0 ? (
            <p className="t-body mb-[var(--s3)]" data-testid="medical-restrictions-hidden">{hiddenWords(hiddenCount)}</p>
          ) : null}
          {readError ? (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title" style={KIOSK_TITLE}>Not read</p>
                <p className="alert-msg" style={KIOSK_TEXT}>{readError}</p>
              </div>
            </div>
          ) : rows === null ? (
            <span className="working" style={KIOSK_TEXT}>Reading medical restrictions...</span>
          ) : rows.length === 0 ? (
            // "None on file" only when the server sent none; a row this screen
            // could not show is counted above instead.
            // After a failed background re-read, an empty list is said as of its read, never as "none" now.
            hiddenCount === 0 ? (
              <p className="t-body">
                {staleSince ? 'No medical restriction was on file when the list was last read.' : 'No medical restriction on file for this athlete.'}
              </p>
            ) : null
          ) : (
            <ul className="grid gap-[var(--s3)]" aria-label="Medical restrictions on file">
              {rows.map((row) => {
                const releaseKey = dateKey(row.restriction_id, 'release_signed_on');
                const lbcKey = dateKey(row.restriction_id, 'lbc_informed_on');
                const voidKey = dateKey(row.restriction_id, 'void_reason');
                const open = row.state !== 'voided';
                return (
                  <li key={row.restriction_id} className="rounded-[var(--r-md)] border border-[color:var(--bone-300)] p-[var(--s3)]">
                    <p className="t-label flex flex-wrap items-center gap-[var(--s2)]">
                      {IN_FORCE_STATES.has(row.state) ? <RestrictedMark /> : null}
                      <span>{STATE_WORDS[row.state]}</span>
                    </p>
                    <p className="t-body mt-[var(--s2)]">
                      From {dayWords(row.start_date)}; minimum end date {dayWords(row.minimum_end_date)}.
                    </p>
                    <p className="t-body">
                      Source: {labelFor(SOURCES, row.source)}. Loss of consciousness: {labelFor(LOC_VALUES, row.loss_of_consciousness)}.
                    </p>
                    <p className="t-body">
                      {row.release_signed_on
                        ? `Physician's release signed ${dayWords(row.release_signed_on)}.`
                        : "Physician's release: not on file."}
                      {' '}
                      {row.lbc_informed_on ? `LBC informed ${dayWords(row.lbc_informed_on)}.` : 'LBC: not yet informed.'}
                    </p>
                    {row.linked_incident_id ? <p className="t-body">Incident: {row.linked_incident_id}</p> : null}
                    {row.note ? <p className="t-body">Staff note: {row.note}</p> : null}
                    {row.voided_at ? (
                      <p className="t-body">
                        Marked entered in error{row.void_reason ? `: ${row.void_reason}` : ''}.
                      </p>
                    ) : null}

                    {open && !row.release_signed_on ? (
                      <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
                        <div className="field">
                          <label className="t-label" htmlFor={`release-${row.restriction_id}`}>Date the release was signed</label>
                          <input
                            id={`release-${row.restriction_id}`}
                            type="date"
                            className="input input--kiosk"
                            value={dates[releaseKey] ?? ''}
                            onChange={(event) => setDates((d) => ({ ...d, [releaseKey]: event.target.value }))}
                          />
                        </div>
                        <button type="button" className="btn" disabled={busy} aria-busy={busy} onClick={() => void submitDate(row.restriction_id, 'release')}>
                          Record release
                        </button>
                      </div>
                    ) : null}

                    {open && !row.lbc_informed_on ? (
                      <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
                        <div className="field">
                          <label className="t-label" htmlFor={`lbc-${row.restriction_id}`}>Date the LBC was informed</label>
                          <input
                            id={`lbc-${row.restriction_id}`}
                            type="date"
                            className="input input--kiosk"
                            value={dates[lbcKey] ?? ''}
                            onChange={(event) => setDates((d) => ({ ...d, [lbcKey]: event.target.value }))}
                          />
                        </div>
                        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void submitDate(row.restriction_id, 'lbc_informed')}>
                          Record LBC date
                        </button>
                      </div>
                    ) : null}

                    {open && viewerCanVoid ? (
                      <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
                        <div className="field grow">
                          <label className="t-label" htmlFor={`void-${row.restriction_id}`}>
                            Entered in error? Say why (gym admin only)
                          </label>
                          <input
                            id={`void-${row.restriction_id}`}
                            className="input input--kiosk"
                            maxLength={500}
                            value={dates[voidKey] ?? ''}
                            onChange={(event) => setDates((d) => ({ ...d, [voidKey]: event.target.value }))}
                          />
                        </div>
                        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void submitVoid(row.restriction_id)}>
                          Mark entered in error
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          {recordOpen ? (
            <div className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
              <p className="t-eyebrow">Record a medical restriction</p>
              <div className="mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2">
                <div className="field">
                  <label className="t-label" htmlFor="mr-source">Source</label>
                  <select id="mr-source" className="select input--kiosk" required disabled={busy} value={record.source} onChange={(event) => setRecord((r) => ({ ...r, source: event.target.value }))}>
                    <option value="">Choose…</option>
                    {SOURCES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="mr-loc">Loss of consciousness</label>
                  <select id="mr-loc" className="select input--kiosk" required disabled={busy} value={record.loss_of_consciousness} onChange={(event) => setRecord((r) => ({ ...r, loss_of_consciousness: event.target.value }))}>
                    <option value="">Choose…</option>
                    {LOC_VALUES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="mr-start">Start date</label>
                  <input id="mr-start" type="date" className="input input--kiosk" disabled={busy} value={record.start_date} onChange={(event) => setRecord((r) => ({ ...r, start_date: event.target.value }))} />
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="mr-end">Minimum end date</label>
                  <input id="mr-end" type="date" className="input input--kiosk" disabled={busy} value={record.minimum_end_date} onChange={(event) => setRecord((r) => ({ ...r, minimum_end_date: event.target.value }))} />
                </div>
              </div>
              <div className="field mt-[var(--s3)]">
                <label className="t-label" htmlFor="mr-incident">Incident id (optional)</label>
                <input id="mr-incident" className="input input--kiosk" maxLength={200} disabled={busy} value={record.linked_incident_id} onChange={(event) => setRecord((r) => ({ ...r, linked_incident_id: event.target.value }))} />
              </div>
              <div className="field mt-[var(--s3)]">
                <label className="t-label" htmlFor="mr-note">Staff note (optional — the athlete and their parent never see this)</label>
                <textarea id="mr-note" className="textarea input--kiosk" rows={2} maxLength={2000} disabled={busy} value={record.note} onChange={(event) => setRecord((r) => ({ ...r, note: event.target.value }))} />
              </div>
              <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                <button type="button" className="btn" disabled={busy} aria-busy={busy} onClick={() => void submitRecord()}>
                  {busy ? 'Saving…' : 'Save restriction'}
                </button>
                <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { recordKey.current = null; setRecordOpen(false); setRecord(EMPTY_RECORD); setRefusal(null); }}>
                  Cancel
                </button>
              </div>
            </div>
          ) : rows !== null && !readError ? (
            <button type="button" className="btn mt-[var(--s3)]" onClick={() => setRecordOpen(true)}>
              Record a restriction
            </button>
          ) : null}

          {refusal ? (
            <div className="mt-[var(--s3)]" role="alert">
              {refusal.split(/ (?=The connection dropped|The list shows)/).every((part) => SAVED_LINES.has(part)) ? null : (
                <span className="stamp stamp--brass stamp--flat stamp--kiosk">
                  <i aria-hidden="true">▲</i> Not saved
                </span>
              )}
              <p className="t-body mt-[var(--s2)]">{refusal}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
