'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { apiBase } from '@/src/lib/apiBase';
import { formatGymDay, gymDayIso } from '@/src/lib/gymTime';
import { NOT_SURE, refusalWords } from '@/src/lib/serverRefusalWords';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { AppNoteCard, type ShownNote, isShownNote } from '@/components/AppNotesList';

// Sparring hard incidents, the staff record (Backbone P20; lane BB-2, PR BB2-7),
// under Recent sparring on Sparring and Limits, for the athlete the page picked.
// The page remounts it (a key) for another athlete.
//
// NEVER HOLDS A SAVE. Nothing here refuses a sparring segment, and an
// incident's notes (USA Boxing report on H2-H4, concussion information on H3)
// are shown with it; they block nothing. The record save's answer carries each
// note's showing (P14, BB2-13): full or badge, and the one-tap seen. A list
// read carries none, and its notes show in full as before.
//
// DAYS LOST are the server's reading of two dates, never typed here: returned
// (with the IOC 2020 band), still out, not recorded (never 0) or voided. Both
// sides are listed: the member's own rounds, and a round where they were the
// partner and were hurt (member_side), each saying whose days they are.
//
// It reimplements NO authorization. The route decides standing, the set-once
// rule, every date check and who may void; this sends the form and shows what
// the server answered. The void control is hidden from a coach only because
// the route would refuse it.

type DaysLost =
  | { status: 'voided' }
  | { status: 'not_recorded' }
  | { status: 'still_out'; first_day_lost: string; days_so_far: number }
  | { status: 'returned'; days: number; ioc_band: string };

export interface StaffIncident {
  incident_id: string;
  exposure_id: string;
  /** The segment's athlete; null on a partner-side row whose athlete was deleted. */
  athlete_id: string | null;
  segment_number: number;
  /** The segment's day sparred (5B-F7); absent from an older server, which keeps the words without it. */
  sparring_day?: string | null;
  incident_type: string;
  involved: string;
  body_area: string | null;
  coach_note: string;
  follow_up_note: string;
  time_loss_from: string | null;
  fully_available_on: string | null;
  usab_report_filed_on: string | null;
  recorded_at: string;
  voided_at: string | null;
  void_reason: string | null;
  member_side: 'athlete' | 'partner';
  days_lost: DaysLost;
  days_lost_count_for_member: boolean;
  notes: ShownNote[];
}

export interface IncidentSegment { exposure_id: string; sparring_day: string; segment_number: number }

/** The server's six types, in its order (SparringIncidentsPanel.test.tsx pins them). Copy PROPOSED, lane BB-2. */
export const INCIDENT_TYPE_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['H1_harder_than_agreed', 'Harder than agreed'],
  ['H2_knockdown_or_count', 'Knockdown or count'],
  ['H3_stopped_head_or_suspected_concussion', 'Stopped for a head blow, or suspected concussion'],
  ['H4_first_aid_injury', 'Injury needing first aid'],
  ['H5_etiquette_breach', 'Etiquette breach'],
  ['H6_gear_failure', 'Gear failure'],
];

/** IOC 2020 consensus statement, Table 4, in the migration's order (pinned by the test). */
export const BODY_AREA_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['head', 'Head'], ['neck', 'Neck'], ['shoulder', 'Shoulder'], ['upper_arm', 'Upper arm'], ['elbow', 'Elbow'],
  ['forearm', 'Forearm'], ['wrist', 'Wrist'], ['hand', 'Hand'], ['chest', 'Chest'], ['thoracic_spine', 'Thoracic spine'],
  ['lumbosacral', 'Lumbosacral'], ['abdomen', 'Abdomen'], ['hip_groin', 'Hip/groin'], ['thigh', 'Thigh'], ['knee', 'Knee'],
  ['lower_leg', 'Lower leg'], ['ankle', 'Ankle'], ['foot', 'Foot'], ['region_unspecified', 'Region unspecified'],
  ['multiple_regions', 'Multiple regions'],
];

/** The form asks from the segment athlete's side; the list names the segment's two sides. */
const INVOLVED_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['athlete', 'This athlete'], ['partner', 'Their partner'], ['both', 'Both'],
];
const INVOLVED_LIST_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['athlete', 'the athlete'], ['partner', 'the partner'], ['both', 'both'],
];

const BAND_WORDS: Readonly<Record<string, string>> = {
  '0': 'IOC band 0', '1-7': 'IOC band 1-7 days', '8-28': 'IOC band 8-28 days', over_28: 'IOC band over 28 days',
};

const words = (pairs: ReadonlyArray<readonly [string, string]>, value: string | null) =>
  pairs.find(([key]) => key === value)?.[1] ?? value ?? 'Not recorded';
const day = (value: string) => formatGymDay(value) ?? value;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function isDaysLost(value: unknown): value is DaysLost {
  if (!value || typeof value !== 'object') return false;
  const lost = value as Record<string, unknown>;
  if (lost.status === 'voided' || lost.status === 'not_recorded') return true;
  if (lost.status === 'still_out') return typeof lost.first_day_lost === 'string' && Number.isInteger(lost.days_so_far);
  return lost.status === 'returned' && Number.isInteger(lost.days) && typeof lost.ioc_band === 'string';
}

/** A row this screen cannot draw whole is counted, never drawn half or let throw (it would take the segment form with it). */
function isIncident(value: unknown): value is StaffIncident {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string';
  const textOrNull = (key: string) => row[key] === null || typeof row[key] === 'string';
  return text('incident_id') && text('exposure_id') && text('incident_type') && text('involved') && text('recorded_at')
    && text('coach_note') && text('follow_up_note') && Number.isInteger(row.segment_number)
    && ['athlete_id', 'body_area', 'time_loss_from', 'fully_available_on', 'usab_report_filed_on', 'voided_at', 'void_reason']
      .every(textOrNull)
    && (row.member_side === 'athlete' || row.member_side === 'partner')
    && typeof row.days_lost_count_for_member === 'boolean' && isDaysLost(row.days_lost)
    && Array.isArray(row.notes) && row.notes.every(isShownNote);
}

/** Days lost in words. Not recorded is never 0. */
export function daysLostWords(lost: DaysLost, voidReason: string | null): string {
  if (lost.status === 'voided') return `Marked entered in error${voidReason ? `: ${voidReason}` : ''}.`;
  if (lost.status === 'not_recorded') return 'Days lost: not recorded.';
  if (lost.status === 'still_out') {
    // The first day lost may be tomorrow: out from then, no day lost yet.
    return lost.days_so_far === 0
      ? `Out from ${day(lost.first_day_lost)}: no day lost yet.`
      : `Still out: ${plural(lost.days_so_far, 'day')} so far, from ${day(lost.first_day_lost)}.`;
  }
  return lost.days === 0
    ? 'Days lost: 0 (back the same or the next day).'
    : `Days lost: ${lost.days} (${BAND_WORDS[lost.ioc_band] ?? lost.ioc_band}).`;
}

/** Whose days, for the member this page is about. */
function whoseWords(row: StaffIncident): string | null {
  if (row.voided_at) return null;
  if (row.days_lost_count_for_member) return "These days count toward this member's days lost.";
  if (row.involved === 'both') return 'Both were involved: these days are not counted against one person.';
  return row.involved === 'partner' ? "These days are the partner's." : "These days are the segment athlete's.";
}

/** The oldest day a segment can be saved for, and so picked here: the route's 365 gym days, today inclusive. */
const OLDEST_DAY_BACK = 364;

function daysBack(today: string, days: number): string {
  const at = new Date(`${today}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
}

/** 5B-F2: one picked day's segments, read on the sparring list's day read. null segments: being read. */
interface DayPick { readonly day: string; readonly segments: readonly IncidentSegment[] | null; readonly failed: boolean; readonly cutOff: boolean }

const EMPTY_RECORD = { exposureId: '', type: '', involved: '', bodyArea: '', note: '' };

/** The follow-up fields still open on a row: each fact is set once, and a return closes the first day. */
function followUpFields(row: StaffIncident) {
  return { from: !row.time_loss_from && !row.fully_available_on, back: !row.fully_available_on, note: !row.follow_up_note };
}

/** A round seen from the partner side whose segment athlete was deleted. */
const ownerDeleted = (row: StaffIncident) => row.member_side === 'partner' && row.athlete_id === null;

/**
 * The follow-up and the report tap: any live record, and a deleted athlete's round when the
 * partner was hurt, on the partner's standing (App Overwatch answer B on #2324; the route, #2325).
 */
const canFollowUp = (row: StaffIncident) => !row.voided_at && !(ownerDeleted(row) && row.involved === 'athlete');

/** Marking it entered in error goes through the segment's athlete: a deleted one's round does not offer it (the route answers 404). */
const canVoid = (row: StaffIncident) => !row.voided_at && row.athlete_id !== null;

/** The record save's body, as the route reads it. */
type RecordBody = Record<string, string>;

/**
 * A record save whose answer never said whether it saved (HALFSAVE-1, 5B-F4): what it sent,
 * and the incidents the list showed before it (null when the list was not read).
 */
interface UnsureRecord { readonly body: RecordBody; readonly before: ReadonlySet<string> | null }

/** A listed incident that is this record: same segment, what happened, who, body area and note. */
const isThisRecord = (row: StaffIncident, body: RecordBody) =>
  row.exposure_id === body.exposure_id
  && row.incident_type === body.incident_type
  && row.involved === body.involved
  && row.body_area === (body.body_area ?? null)
  && row.coach_note === (body.coach_note ?? '');

export default function SparringIncidentsPanel({ athleteId, segments, segmentsCutOff = false, nameOf, onBusy }: {
  athleteId: string;
  /** The segments the page has read for this athlete; null while they are not read. */
  segments: readonly IncidentSegment[] | null;
  /** The page's list stopped at its entry limit, so older segments in its window are not in it (5B-F2). */
  segmentsCutOff?: boolean;
  /** The page's roster names, for the athlete of a round seen from the partner side. */
  nameOf: (id: string) => string | undefined;
  /** Told when a write starts and ends, so the page can lock its athlete pick. */
  onBusy?: (busy: boolean) => void;
}) {
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  // The client session names a gym admin 'admin' (ClubRole); the route admits
  // organization_admin and admin to void and refuses everyone else.
  const viewerCanVoid = session?.role === 'admin';
  const [rows, setRows] = useState<StaffIncident[] | null>(null);
  const [hidden, setHidden] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** The last write's answer did not say whether it saved (none came back, or a 5xx). */
  const [unsure, setUnsure] = useState(false);
  const refuse = (text: string) => { setUnsure(false); setRefusal(text); };
  const [saved, setSaved] = useState<string | null>(null);
  const [recordOpen, setRecordOpen] = useState(false);
  /** A day picked for a segment the page's list does not reach; its segments replace the list in the pick. */
  const [dayPick, setDayPick] = useState<DayPick | null>(null);
  const daySeq = useRef(0);
  const [record, setRecord] = useState(EMPTY_RECORD);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  /** The showings a record save answered with, by incident: drawn over the list's notes of the same key. */
  const [showings, setShowings] = useState<Record<string, ShownNote[]>>({});
  // Answers that land after the panel left are dropped. Set in the effect,
  // so a development remount (StrictMode) turns it back on.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  // One write at a time, held in a ref so two taps in one frame still send one.
  const writing = useRef(false);
  // Only the newest read lands: a slow first read cannot paint over the read after a write.
  const readSeq = useRef(0);
  /** The list as last read, for the checks made right after a read (5B-F4). */
  const rowsRead = useRef<StaffIncident[] | null>(null);
  /** A record save not known to have saved; its form stays open with what was typed. */
  const unsureRecord = useRef<UnsureRecord | null>(null);
  /** unsureRecord is set: drawn as the deliberate "Save again anyway". */
  const [recordUnsure, setRecordUnsure] = useState(false);
  const holdUnsure = (attempt: UnsureRecord | null) => {
    unsureRecord.current = attempt;
    setRecordUnsure(attempt !== null);
  };

  /** Reads the list; resolves whether this read landed (false when it failed or a newer one took over). */
  const read = useCallback(async (): Promise<boolean> => {
    const seq = ++readSeq.current;
    const current = () => live.current && seq === readSeq.current;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/sparring-incidents?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string; incidents?: unknown };
      if (!current()) return false;
      if (!response.ok || !Array.isArray(payload.incidents)) {
        setReadError(refusalWords({ error: payload.error, status: response.status }));
        return false;
      }
      const shown = payload.incidents.filter(isIncident);
      setReadError(null);
      setHidden(payload.incidents.length - shown.length);
      rowsRead.current = shown;
      setRows(shown);
      return true;
    } catch {
      if (current()) setReadError('The sparring incidents could not be read. Nothing is shown as none because of it.');
      return false;
    }
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void read(); }, [read]);
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);

  const key = (id: string, field: string) => `${id}:${field}`;
  const input = (id: string, field: string) => inputs[key(id, field)] ?? '';
  const setInput = (id: string, field: string, value: string) => setInputs((all) => ({ ...all, [key(id, field)]: value }));

  // One write at a time: every control is disabled while one is out, so a
  // double tap cannot record two incidents.
  // Resolves 'saved', 'refused' or 'unknown' (no answer came back: it may have saved).
  const post = async (body: Record<string, unknown>, done: string,
    onSaved?: (answer: unknown) => void): Promise<'saved' | 'refused' | 'unknown'> => {
    if (writing.current) return 'refused';
    writing.current = true;
    setBusy(true);
    setRefusal(null);
    setUnsure(false);
    setSaved(null);
    let answered: Response | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/sparring-incidents`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        // Only a refusal (4xx) is known to have changed nothing; a 5xx may have saved first.
        const known = response.status < 500;
        if (live.current) {
          setUnsure(!known);
          setRefusal(refusalWords({ error: payload.error, status: response.status }));
        }
        return known ? 'refused' : 'unknown';
      }
      if (live.current) setSaved(done);
      answered = response;
      return 'saved';
    } catch {
      // A lost answer looks like a lost request: whether it saved is not known.
      if (live.current) {
        setUnsure(true);
        setRefusal(NOT_SURE);
      }
      return 'unknown';
    } finally {
      // The list on screen is what the server says, never what this form assumed.
      if (live.current) await read();
      writing.current = false;
      if (live.current) setBusy(false);
      // The save's answer body (its notes' showings) is read after the lock is let go: a body
      // that never arrives holds no control and no save (OD-2026-10-10-007 ruling 3).
      const later = answered as Response | null;
      if (later && onSaved) void later.json().then((answer: unknown) => { if (live.current) onSaved(answer); }, () => {});
    }
  };

  /** The segments the pick offers: a picked day's, else the page's. */
  const offered = dayPick ? dayPick.segments : segments;

  /** Reads one day's segments for the pick (5B-F2); only the newest pick lands. */
  const pickDay = async (value: string) => {
    const seq = ++daySeq.current;
    setRecord((r) => ({ ...r, exposureId: '' }));
    if (!value) {
      setDayPick(null);
      return;
    }
    setDayPick({ day: value, segments: null, failed: false, cutOff: false });
    const landed = (pick: DayPick) => { if (live.current && seq === daySeq.current) setDayPick(pick); };
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/sparring-exposure?athlete_id=${encodeURIComponent(athleteId)}&day=${encodeURIComponent(value)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { entries?: unknown; entries_truncated?: unknown };
      if (!response.ok || !Array.isArray(payload.entries)) throw new Error('day');
      const daySegments = (payload.entries as Array<IncidentSegment & { voided_at?: string | null }>)
        .filter((entry) => !entry.voided_at && typeof entry.exposure_id === 'string')
        .map((entry) => ({ exposure_id: entry.exposure_id, sparring_day: entry.sparring_day, segment_number: entry.segment_number }));
      landed({ day: value, segments: daySegments, failed: false, cutOff: payload.entries_truncated === true });
    } catch {
      landed({ day: value, segments: [], failed: true, cutOff: false });
    }
  };

  /** The record form as the route reads it; null (and the form is told) when it is not complete. */
  const recordBody = (): RecordBody | null => {
    // Only a segment on screen: one the list no longer shows is not sent.
    const onScreen = (offered ?? []).some((s) => s.exposure_id === record.exposureId);
    if (!onScreen || !record.type || !record.involved) {
      refuse('Choose the segment, what happened and who was involved; Save needs all three.');
      return null;
    }
    return {
      action: 'record',
      exposure_id: record.exposureId,
      incident_type: record.type,
      involved: record.involved,
      ...(record.bodyArea ? { body_area: record.bodyArea } : {}),
      ...(record.note.trim() ? { coach_note: record.note.trim() } : {}),
    };
  };

  /**
   * Save. A save not known to have saved keeps the form and what was typed (HALFSAVE-1,
   * 5B-F4), and while one is pending Save never sends by itself: the first request may still
   * be running, and the route takes no client id, so a list that does not show it yet does not
   * show it failed. Save then only reads the list again: the earlier save on it closes the form;
   * anything else stays not known. Sending it again is the coach's own choice (sendAgain).
   */
  const submitRecord = async () => {
    const body = recordBody();
    if (!body) return;
    const earlier = unsureRecord.current;
    if (!earlier) {
      await sendRecord(body);
      return;
    }
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    let landed = false;
    try {
      landed = await read();
    } finally {
      writing.current = false;
      if (live.current) setBusy(false);
    }
    if (!live.current) return;
    if (landed && listShows(earlier)) {
      if (JSON.stringify(earlier.body) === JSON.stringify(body)) {
        savedAfterAll();
      } else {
        // The form was changed after the earlier save, which is on the list: nothing is sent,
        // and the next Save records the changed one as a second incident.
        holdUnsure(null);
        setUnsure(false);
        setRefusal(null);
        setSaved('The earlier save is on the list. Save again only to record a second incident.');
      }
      return;
    }
    setUnsure(true);
    setRefusal(NOT_SURE);
  };

  /** "Save again anyway": the coach chose to send it again while the earlier save is not known. */
  const sendAgain = async () => {
    const body = recordBody();
    if (body) await sendRecord(body);
  };

  const sendRecord = async (body: RecordBody) => {
    const attempt: UnsureRecord = {
      body,
      before: rowsRead.current ? new Set(rowsRead.current.map((row) => row.incident_id)) : null,
    };
    const outcome = await post(body, 'Incident saved.', keepShowings);
    if (!live.current) return;
    if (outcome === 'saved') {
      closeRecord();
    } else if (outcome === 'unknown') {
      // The list, read again, shows it saved; or the form stays with what was typed.
      if (listShows(attempt)) savedAfterAll();
      else holdUnsure(attempt);
    }
  };

  const closeRecord = () => {
    holdUnsure(null);
    setRecordOpen(false);
    setRecord(EMPTY_RECORD);
    // A reopened form starts from the page's list, not the last day picked.
    daySeq.current += 1;
    setDayPick(null);
  };

  /**
   * Whether the list as last read shows this save: a new incident that is this record, new
   * meaning not on the list read before it. With no list read before it, nothing shows it:
   * the same incident may be on file already (an older record), so it stays not known.
   */
  const listShows = (attempt: UnsureRecord): boolean =>
    attempt.before !== null
    && (rowsRead.current ?? []).some((row) => !attempt.before?.has(row.incident_id) && isThisRecord(row, attempt.body));

  /** The list shows a save whose answer was lost: the form closes as a saved one does. */
  const savedAfterAll = () => {
    closeRecord();
    setUnsure(false);
    setRefusal(null);
    setSaved('Incident saved.');
  };

  // Only notes with a showing: a save whose showings were not recorded answers the notes as a list read does.
  const keepShowings = (answer: unknown) => {
    const incident = (answer as { incident?: { incident_id?: unknown; notes?: unknown } } | null)?.incident;
    if (typeof incident?.incident_id !== 'string' || !Array.isArray(incident.notes)) return;
    const shown = incident.notes.filter((note) => isShownNote(note) && note.display !== undefined) as ShownNote[];
    if (shown.length) setShowings((all) => ({ ...all, [incident.incident_id as string]: shown }));
  };

  const submitFollowUp = async (row: StaffIncident) => {
    // Only the fields still shown: one another member of staff has since filled is not sent again.
    const body: Record<string, unknown> = { action: 'follow_up', incident_id: row.incident_id };
    const shown = followUpFields(row);
    if (shown.from && input(row.incident_id, 'from')) body.time_loss_from = input(row.incident_id, 'from');
    if (shown.back && input(row.incident_id, 'back')) body.fully_available_on = input(row.incident_id, 'back');
    if (shown.note && input(row.incident_id, 'note').trim()) body.follow_up_note = input(row.incident_id, 'note').trim();
    if (Object.keys(body).length === 2) {
      refuse('Enter a date or a follow-up note first.');
      return;
    }
    if (await post(body, 'Follow-up saved.') === 'saved') {
      setInputs((all) => Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(`${row.incident_id}:`))));
    }
  };

  const submitVoid = async (row: StaffIncident) => {
    const reason = input(row.incident_id, 'void').trim();
    if (!reason) {
      refuse('Say why this record was entered in error.');
      return;
    }
    await post({ action: 'void', incident_id: row.incident_id, reason }, 'Marked entered in error.');
  };

  const segmentWords = (s: IncidentSegment) => `${day(s.sparring_day)} · segment ${s.segment_number}`;

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" data-kept="" aria-label="Sparring incidents"
      data-testid="spar-incidents">
      <h2 className="t-eyebrow">Hard incidents</h2>
      <p className="t-body text-[color:var(--bone-300)]">
        A hard incident in a sparring segment, as you saw it. It never holds a save. Days lost come from two dates:
        the first day the member could not train, and the day they were back to full training.
      </p>

      {readError ? (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title" style={KIOSK_TITLE}>Not read</p>
            <p className="alert-msg" style={KIOSK_TEXT}>{readError}</p>
          </div>
        </div>
      ) : rows === null ? (
        <p className="t-body">Reading sparring incidents…</p>
      ) : (
        <>
          {hidden > 0 && (
            <p className="t-body" data-testid="spar-incidents-hidden">
              {plural(hidden, 'incident record')} could not be shown. Nothing is shown as none because of it.
            </p>
          )}
          {rows.length === 0 && hidden === 0 && <p className="t-body">No hard incident on file for this member.</p>}
          <ul className="space-y-[var(--s3)]">
            {rows.map((row) => {
              const open = !row.voided_at;
              const canWrite = canFollowUp(row);
              const fields = followUpFields(row);
              const owner = row.athlete_id ? nameOf(row.athlete_id) : undefined;
              return (
                <li key={row.incident_id} data-testid="spar-incident"
                  className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s3)] space-y-[var(--s2)]">
                  <p className="t-body font-semibold">
                    {words(INCIDENT_TYPE_WORDS, row.incident_type)}
                    {row.sparring_day ? ` · sparred ${day(row.sparring_day)}` : ''} · segment {row.segment_number} · recorded{' '}
                    {formatGymDay(row.recorded_at) ?? row.recorded_at}
                  </p>
                  {row.member_side === 'partner' && (
                    <p className="t-body">As the partner, in {owner ? `${owner}'s` : "another member's"} segment.</p>
                  )}
                  {open && ownerDeleted(row) && (
                    <p className="t-body">
                      {canWrite
                        ? "That segment's athlete was deleted. Its follow-up can still be recorded here; it can no longer be marked entered in error."
                        : "That segment's athlete was deleted: this record can be read, not changed."}
                    </p>
                  )}
                  <p className="t-body">
                    Involved: {words(INVOLVED_LIST_WORDS, row.involved)} · body area{' '}
                    {words(BODY_AREA_WORDS, row.body_area).toLowerCase()}
                  </p>
                  <p className="t-body">{daysLostWords(row.days_lost, row.void_reason)}</p>
                  {whoseWords(row) && <p className="t-body">{whoseWords(row)}</p>}
                  {row.coach_note && <p className="t-body text-[color:var(--bone-300)]">{row.coach_note}</p>}
                  {row.follow_up_note && <p className="t-body">Follow-up: {row.follow_up_note}</p>}

                  {open && row.notes.map((listed) => showings[row.incident_id]?.find((s) => s.key === listed.key) ?? listed)
                    .map((note) => (
                    <AppNoteCard key={note.key} note={note} testId={`spar-note-${note.key}`}
                      who={note.athlete_id && note.athlete_id !== athleteId ? nameOf(note.athlete_id) ?? 'another member' : null}>
                      {note.key === 'usab_incident_report' && (row.usab_report_filed_on ? (
                        <p className="t-body">Report filed {day(row.usab_report_filed_on)}.</p>
                      ) : canWrite && (
                        <button type="button" className="btn" disabled={busy}
                          onClick={() => void post({ action: 'usab_report', incident_id: row.incident_id }, 'Report date saved.')}>
                          Report filed today
                        </button>
                      ))}
                    </AppNoteCard>
                  ))}

                  {canWrite && (fields.back || fields.note) && (
                    <div className="flex flex-wrap items-end gap-[var(--s3)]">
                      {fields.from && (
                        <div className="field">
                          <label className="t-label" htmlFor={`inc-from-${row.incident_id}`}>First day unable to train</label>
                          <input id={`inc-from-${row.incident_id}`} type="date" className="input input--kiosk"
                            value={input(row.incident_id, 'from')}
                            onChange={(event) => setInput(row.incident_id, 'from', event.target.value)} />
                        </div>
                      )}
                      {fields.back && (
                        <div className="field">
                          <label className="t-label" htmlFor={`inc-back-${row.incident_id}`}>Back to full training on</label>
                          <input id={`inc-back-${row.incident_id}`} type="date" className="input input--kiosk"
                            value={input(row.incident_id, 'back')}
                            onChange={(event) => setInput(row.incident_id, 'back', event.target.value)} />
                        </div>
                      )}
                      {fields.note && (
                        <div className="field grow">
                          <label className="t-label" htmlFor={`inc-note-${row.incident_id}`}>Follow-up note</label>
                          <input id={`inc-note-${row.incident_id}`} className="input input--kiosk" maxLength={2000}
                            value={input(row.incident_id, 'note')}
                            onChange={(event) => setInput(row.incident_id, 'note', event.target.value)} />
                        </div>
                      )}
                      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void submitFollowUp(row)}>
                        Save follow-up
                      </button>
                    </div>
                  )}

                  {canVoid(row) && viewerCanVoid && (
                    <div className="flex flex-wrap items-end gap-[var(--s3)]">
                      <div className="field grow">
                        <label className="t-label" htmlFor={`inc-void-${row.incident_id}`}>
                          Entered in error? Say why (gym admin only)
                        </label>
                        <input id={`inc-void-${row.incident_id}`} className="input input--kiosk" maxLength={500}
                          value={input(row.incident_id, 'void')}
                          onChange={(event) => setInput(row.incident_id, 'void', event.target.value)} />
                      </div>
                      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void submitVoid(row)}>
                        Mark entered in error
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {recordOpen ? (
        <fieldset disabled={busy} className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s3)] border-0 m-0">
          <legend className="t-eyebrow">Record a hard incident</legend>
          <div className="field">
            <label className="t-label" htmlFor="inc-segment">Segment</label>
            <select id="inc-segment" className="select input--kiosk" value={record.exposureId}
              onChange={(event) => setRecord((r) => ({ ...r, exposureId: event.target.value }))}>
              <option value="">{offered === null ? 'Reading the segments…' : 'Choose a segment'}</option>
              {(offered ?? []).map((s) => <option key={s.exposure_id} value={s.exposure_id}>{segmentWords(s)}</option>)}
            </select>
            {dayPick ? (
              dayPick.failed ? (
                <p className="t-body" role="alert">That day&apos;s segments could not be read. This does not mean there were none.</p>
              ) : dayPick.segments !== null && dayPick.segments.length === 0 ? (
                <p className="t-body">No segment on that day.</p>
              ) : dayPick.cutOff ? (
                <p className="t-body">Showing the latest {dayPick.segments?.length} segments of that day.</p>
              ) : null
            ) : segmentsCutOff ? (
              <p className="t-body">This list stops at the latest segments. For an older one, pick its day below.</p>
            ) : segments !== null && segments.length === 0 ? (
              <p className="t-body">No segment in this window. Widen the window under Recent sparring, or pick a day below.</p>
            ) : null}
          </div>
          <div className="field">
            <label className="t-label" htmlFor="inc-day">Or a segment from another day</label>
            <input id="inc-day" type="date" className="input input--kiosk" value={dayPick?.day ?? ''}
              max={gymDayIso() ?? undefined} min={(() => { const today = gymDayIso(); return today ? daysBack(today, OLDEST_DAY_BACK) : undefined; })()}
              onChange={(event) => void pickDay(event.target.value)} />
          </div>
          {([['inc-type', 'What happened', 'type', INCIDENT_TYPE_WORDS],
            ['inc-involved', 'Who was involved', 'involved', INVOLVED_WORDS]] as const).map(([id, text, field, pairs]) => (
            <div key={id} className="field">
              <label className="t-label" htmlFor={id}>{text}</label>
              <select id={id} className="select input--kiosk" value={record[field]}
                onChange={(event) => setRecord((r) => ({ ...r, [field]: event.target.value }))}>
                <option value="">Choose</option>
                {pairs.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select>
            </div>
          ))}
          <div className="field">
            <label className="t-label" htmlFor="inc-area">Body area (optional)</label>
            <select id="inc-area" className="select input--kiosk" value={record.bodyArea}
              onChange={(event) => setRecord((r) => ({ ...r, bodyArea: event.target.value }))}>
              <option value="">Not recorded</option>
              {BODY_AREA_WORDS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
            <p className="t-body text-[color:var(--bone-300)]">
              Multiple regions is one injury that crosses regions. Separate injuries are separate records.
            </p>
          </div>
          <div className="field">
            <label className="t-label" htmlFor="inc-note">Note (optional)</label>
            <textarea id="inc-note" className="textarea input--kiosk" rows={2} maxLength={2000} value={record.note}
              onChange={(event) => setRecord((r) => ({ ...r, note: event.target.value }))} />
          </div>
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="button" className="btn" onClick={() => void submitRecord()}>{busy ? 'Saving…' : 'Save incident'}</button>
            {recordUnsure && (
              <button type="button" className="btn btn--ghost" onClick={() => void sendAgain()}>Save again anyway</button>
            )}
            <button type="button" className="btn btn--ghost"
              onClick={() => { closeRecord(); setRefusal(null); }}>
              Cancel
            </button>
          </div>
        </fieldset>
      ) : (
        <button type="button" className="btn" disabled={busy} onClick={() => { setSaved(null); setRecordOpen(true); }}>
          Record a hard incident
        </button>
      )}

      {saved && <p className="t-body" role="status" style={KIOSK_TEXT}>{saved}</p>}
      {refusal && (
        <div role="alert">
          <span className="stamp stamp--brass stamp--flat stamp--kiosk">
            <i aria-hidden="true">▲</i> {unsure ? 'Not known if saved' : 'Not saved'}
          </span>
          <p className="t-body mt-[var(--s2)]">{refusal}</p>
        </div>
      )}
    </section>
  );
}

/** 19.1 px for text the kiosk type floor does not reach (bare text, unlayered .alert-* sizes). */
const KIOSK_TEXT = { fontSize: 'var(--t-md)' } as const;
/** .alert-title's `font` shorthand also sets line-height 1, which crowds a wrapped 19.1 px title. */
const KIOSK_TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;
