'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import ClusterNav from '@/components/ClusterNav';
import MedicalRestrictionsPanel from '@/components/MedicalRestrictionsPanel';
import FamilyNotesPosted from '@/components/FamilyNotesPosted';
import {
  ATHLETE_SAFETY_PAGE,
  CLEARANCE_BOARD_PAGE,
  DECISION_LOOP_PAGE,
  POST_TO_FAMILY_SECTION,
  handOffArrivalAthlete,
  isPlainClick,
  takeArrivalAthlete,
} from '@/components/decisionLoopArrival';
import {
  CLEARANCE_UNREAD,
  clearanceBadge,
  readActiveHold,
  readClearance,
  whenPassed,
  type ActiveHold,
  type ClearanceReading,
} from '@/components/clearanceReading';
import { TRAINING_HOLD_GLYPH, TRAINING_HOLD_LABEL } from '@/components/RefusalStamp';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric, formatGymDateTimeShort } from '@/src/lib/gymTime';
import { isMinor } from '@/src/lib/minorAge';
import ReturnPlanBlock, { type Outcome, type PlanDraft } from '@/components/ReturnPlanBlock';
import WorkAxis from '@/components/WorkAxis';
import { type RecheckOutcome, recheckLine } from '@/components/saveFailureWords';
import { painScoreLabel } from '@/src/shared/painScoreLabel';

// ATHLETE SAFETY (S2-3 "A: One job page"; lane AS-5): one athlete's Injury
// Record, Medical Restrictions and the family's page, on one page. It is not
// the Clearance Board: that board stays "clearance + holds only" (2026-08-15,
// OD-2026-11-11-002; AS-5 Q1 = A), and holds are placed, lifted and clearance
// set there only (Q2 = A). The athlete arrives in page memory, never in the
// address (#1474 Q2 = C; Q3 = A); the old addresses /coach/injuries and
// /coach/medical-restrictions open their sections here by #anchor.
//
// The Injury Record section is the coach's injury record (map item 11). It was
// a separate page, linked from the sports-medicine board, because that board's
// surface rule (owner decision 2026-08-15) keeps body areas and clinical detail
// off it; Jason chose that page 2026-10-04.
//
// NOT DIAGNOSTIC: the coach records what a person reported or a clinician
// stated, and says which. Nothing here pauses training -- a training hold does,
// and an injury only links to one. Authorization is entirely the route's
// (/api/pilot/coach/injuries): this page sends the form and shows what the
// server says back.
//
// The vocabularies below mirror athleteInjuries.ts (a client page cannot import
// the server module); page.test.tsx pins them to it.

const BODY_AREAS = [
  'head', 'face', 'neck', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand',
  'chest', 'ribs', 'abdomen', 'back', 'hip', 'groin', 'thigh', 'knee', 'lower_leg',
  'ankle', 'foot', 'other',
];
const TYPES: Record<string, string> = {
  sprain_strain: 'Sprain / strain', cut: 'Cut', fracture: 'Fracture', head_injury: 'Head injury', other: 'Other',
};
const CONTEXTS: Record<string, string> = { training: 'Training', competition: 'Competition' };
const REPORTED_BY: Record<string, string> = {
  athlete: 'The athlete told us', parent_guardian: 'A parent or guardian told us',
  coach_observed: 'A coach saw it', clinician: 'A clinician stated it',
};

interface RosterAthlete { athlete_id: string; full_name?: string; dob?: string | null }

interface Injury {
  injury_id: string;
  injury_date: string;
  body_area: string;
  injury_type: string;
  context: string;
  reported_by: string;
  staff_note: string;
  expected_return_date: string | null;
  returned_on: string | null;
  linked_rtt_plan_id: string | null;
  linked_hold_id: string | null;
  linked_clearance_status_id: string | null;
  linked_pain_report_id: string | null;
  plan_earliest_return_date: string | null;
}

interface Candidates {
  holds: Array<{ hold_id: string; scope: string; status: string; placed_at: string }>;
  plans: Array<{ plan_id: string; triggering_event: string; event_date: string; earliest_return_date: string | null; status: string }>;
  clearances: Array<{ status_id: string; status: string; effective_at: string }>;
  painReports: Array<{ near_miss_id: string; severity: string; pain_score?: number | null; created_at: string }>;
}

const NO_CANDIDATES: Candidates = { holds: [], plans: [], clearances: [], painReports: [] };

const EMPTY_FORM = {
  injury_date: '', body_area: 'other', injury_type: 'other', context: 'training', reported_by: 'athlete',
  staff_note: '', expected_return_date: '', returned_on: '',
  linked_rtt_plan_id: '', linked_hold_id: '', linked_clearance_status_id: '', linked_pain_report_id: '',
};
type Form = typeof EMPTY_FORM;
const FORM_FIELDS = Object.keys(EMPTY_FORM) as Array<keyof Form>;

/** One Record injury press as the server keeps it: the staff note trimmed (route.ts), an empty field as empty. */
type SentInjury = Form;
function sentOf(form: Form): SentInjury {
  return { ...form, staff_note: form.staff_note.trim() };
}
function sameSent(a: SentInjury, b: SentInjury): boolean {
  return FORM_FIELDS.every((k) => a[k] === b[k]);
}
/** A new listed injury counts as one press of this entry on the fields the lost-answer check has always used. */
const LISTED_FIELDS = ['injury_date', 'body_area', 'injury_type', 'context', 'reported_by', 'staff_note'] as const;
function listedAs(i: Injury, s: SentInjury): boolean {
  return LISTED_FIELDS.every((k) => String(i[k] ?? '') === s[k]);
}
/** A listed injury holds exactly what the form holds, every field. */
function listedIsForm(i: Injury, s: SentInjury): boolean {
  return FORM_FIELDS.every((k) => String(i[k] ?? '') === s[k]);
}

/** An earlier press of this entry is what saved, and the form was changed after it (OVERWATCH 7399446355; #2457 GO). */
const SAVED_NOT_CHANGE = 'The connection dropped, and the screen checked again: the injury record saved as an earlier Record injury press sent it. The change made after that was not saved.';

/** A lost edit whose re-read was read and shows the old values (36-F11). A failed read keeps recheckLine's "could not check". */
const CHANGE_NOT_SHOWN = 'The connection dropped, and the screen checked again: the list does not show your change. Look at it before you save again.';

/** The line for an entry confirmed saved: plain saved, unless the form was changed after an earlier press and what saved is not what the form holds. */
function savedLine(sent: readonly SentInjury[], now: SentInjury, listed: Injury | null): string {
  const changed = sent.some((s) => !sameSent(s, now));
  return changed && !(listed && listedIsForm(listed, now)) ? SAVED_NOT_CHANGE : recheckLine('the injury record', 'saved');
}

function words(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A date-only value (YYYY-MM-DD), shown as that calendar day. */
function day(value: string | null): string {
  return value ? formatGymDateNumeric(`${value.slice(0, 10)}T12:00:00Z`) ?? value : '';
}

/** A Postgres timestamptz text ('2026-09-01 01:30:00+00'), shown as the gym's local day, not UTC's. */
function stamp(value: string): string {
  const iso = value.trim().replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return formatGymDateNumeric(iso) ?? value.slice(0, 10);
}

/** The current link stays visible even when it is older than the newest twenty offered. */
function keepCurrent(current: string, ids: string[]) {
  return current && !ids.includes(current) ? <option value={current}>Linked record (older)</option> : null;
}

/** Whole days between two YYYY-MM-DD dates -- arithmetic on what was entered, nothing inferred. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function formFrom(injury: Injury): Form {
  return {
    injury_date: injury.injury_date, body_area: injury.body_area, injury_type: injury.injury_type,
    context: injury.context, reported_by: injury.reported_by, staff_note: injury.staff_note,
    expected_return_date: injury.expected_return_date ?? '', returned_on: injury.returned_on ?? '',
    linked_rtt_plan_id: injury.linked_rtt_plan_id ?? '', linked_hold_id: injury.linked_hold_id ?? '',
    linked_clearance_status_id: injury.linked_clearance_status_id ?? '',
    linked_pain_report_id: injury.linked_pain_report_id ?? '',
  };
}

/** Active plans of the athlete that no listed injury links to (a plan whose link failed, or one unlinked since), worded for display. */
function loosePlansOf(injuries: Injury[], candidates: Candidates): string[] {
  const linked = new Set(injuries.map((i) => i.linked_rtt_plan_id));
  return candidates.plans
    .filter((p) => p.status === 'active' && !linked.has(p.plan_id))
    .map((p) => `${words(p.triggering_event)} ${day(p.event_date)}`);
}

/** The page alert's title when it repeats what a Return plan block answered. */
const SAID_TITLE: Record<Outcome['kind'], string> = { saved: 'Saved', refused: 'Not done', unknown: 'Not known' };

async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error ? body.error : fallback;
}

/**
 * The sections an old address or a link scrolls to. The Injury Record is not
 * one: it sits under the pick and the Training Hold section, and scrolling to
 * it would only push both off the screen.
 */
const SECTIONS = ['medical-restrictions', POST_TO_FAMILY_SECTION];

/** How long a read may go unanswered before it is said as unread: the Decision Loop's roster wait. */
const READ_WAIT_MS = 15_000;

/** A moment on both clocks: the wall clock can be set back, and the other may stop while a tablet sleeps. */
interface Moment { readonly wall: number; readonly steady: number }
const moment = (): Moment => ({ wall: Date.now(), steady: performance.now() });

/** How long ago `since` was, by whichever clock moved on further. */
function gone(since: Moment): number {
  const now = moment();
  return Math.max(0, now.wall - since.wall, now.steady - since.steady);
}

/** What is left of a wait since `since`; never more than the whole wait. */
function waitLeft(since: Moment, wait = READ_WAIT_MS): number {
  return Math.max(0, wait - gone(since));
}

/** The longest an end-date read is given to answer, on a network known to be slow, before the page asks again. */
const LONGEST_REPLY_MS = 120_000;

/** One clearance read: its number, counted as they are sent, when it was sent, and whether it is still out. */
interface ClearanceRead { readonly seq: number; readonly sent: Moment; out: boolean }

/** The latest answer taken from the server, kept while the screen says unread. */
interface LatestAnswer {
  readonly cleared: boolean;
  /** The latest server time of any answer taken: it never goes back, even when the server's clock does. */
  readonly at: string | null;
  readonly seq: number;
  /** The newest read sent when it landed: any read after that was evaluated later, whatever the clocks say. */
  readonly landed: number;
}

/** Of two end dates, the sooner; null is none. */
function soonerEnd(a: string | null, b: string | null): string | null {
  if (!a || !b) return a ?? b;
  return new Date(b) < new Date(a) ? b : a;
}

/** Which of two answers the server evaluated later (over 0: this one); by the order they were sent if either has no time. */
function evaluatedAfter(answer: ClearanceReading, seq: number, last: LatestAnswer): number {
  if (!answer.evaluated_at || !last.at) return seq - last.seq;
  if (answer.evaluated_at === last.at) return 0;
  return answer.evaluated_at > last.at ? 1 : -1;
}

/** Whether the answer's own end date has passed on this device's clock. */
function endHasPassed(answer: ClearanceReading): boolean {
  return answer.ends_at !== null && new Date(answer.ends_at).getTime() <= Date.now();
}

/** A "cleared" that was asked for before its end date and has only been answered after it. */
function answeredPastItsEnd(answer: ClearanceReading, askedAt: number): boolean {
  return answer.clearance === 'cleared' && endHasPassed(answer) && askedAt < new Date(answer.ends_at ?? '').getTime();
}

/** readClearance, except that a "cleared" the server put no time on cannot be placed among the others, so it is unread. */
async function readTimedClearance(athleteId: string): Promise<ClearanceReading> {
  const answer = await readClearance(athleteId);
  return answer.clearance === 'cleared' && !answer.evaluated_at ? CLEARANCE_UNREAD : answer;
}

/** When a reading's last answered read was sent, with its day: a tablet can be left open overnight. */
function notCheckedSince(what: string, answeredAt: number): string {
  return `${what} not checked since ${formatGymDateTimeShort(new Date(answeredAt).toISOString())}.`;
}

/**
 * Runs one request, and its body read, for at most READ_WAIT_MS (INJWORDS-1).
 * Past that the request is aborted and this rejects, which every caller here
 * already treats as no answer: a lost reply, never a refusal.
 */
async function withinLimit<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('no answer')); }, READ_WAIT_MS);
  });
  try {
    return await Promise.race([run(controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The chosen athlete's clearance and active Training Hold, read only (AS-5
 * Q2 = A): clearance is set, and a hold placed and lifted, on the Clearance
 * Board, and this section links there, on this athlete. The reads, the badge
 * and the end-date timer are the board's (components/clearanceReading.ts;
 * Q-B1, Q-B2 and Q-B3 = A on #2041) and so are the words (Q-B4 = A), each cut
 * before the part about the board's own controls.
 *
 * NOTHING IS DRAWN UNTIL BOTH READS HAVE SETTLED. A read that found no hold
 * draws no hold mark, only the link (where the board draws its place button),
 * so a hold still being read must not sit under a badge as if it were "no
 * hold". While either read is out the section shows the heading and the name
 * and nothing else. A read that failed, or that is still unanswered after
 * READ_WAIT_MS, says the board's unread sentence for it; an answer that comes
 * after that is still shown.
 *
 * A CLEARANCE CAN RUN OUT WHILE THE PAGE IS OPEN. As on the board, a clearance
 * in force with an end date is read again when that date arrives, and the
 * section shows what the route answers; a re-read that fails keeps the end
 * date, so it goes on being asked. Two things differ from the board, both so
 * that a "cleared" past its end date cannot stay up on a slow or silent
 * network: an answer is shown when the server evaluated it later than the one
 * on screen, not only when it is the newest read sent (re-reads go out every 30
 * seconds, so on a network slower than that the board would throw every answer
 * away);
 * and a re-read still unanswered after READ_WAIT_MS is said as unread, as the
 * first read is.
 *
 * A RE-READ ON RETURN WITH NO ANSWER (REREAD-6, 21E-F4). A hold or clearance
 * already on screen is said as unread once its re-read fails or has gone
 * READ_WAIT_MS with no answer, with "not checked since" the time its last
 * answered read was sent. The wait runs from the first unanswered read, so
 * coming back again and again cannot keep an old reading up. The next answer
 * takes the line away. One exception: a clearance that is not "cleared" stays up
 * when the read with no answer was already out as it landed.
 *
 * A REFUSED CLEARANCE READ (401, 403; OVERWATCH 8078640842 on #3068) is not a
 * failed one. It takes the clearance down at once, and only a read sent after
 * the refusal came back can bring one up again.
 *
 * Mounted with `key={athleteId}`, so one athlete's reading is never on screen
 * under another's name.
 */
function TrainingHoldSection({ athleteId, name }: { readonly athleteId: string; readonly name: string }) {
  // undefined: not read yet. 'unavailable': nobody could look.
  const [hold, setHold] = useState<ActiveHold | null | 'unavailable' | undefined>(undefined);
  // undefined: not read yet. A clearance of 'unavailable': nobody could look.
  const [clearance, setClearance] = useState<ClearanceReading | undefined>(undefined);

  // The hold and its clearance are read on mount and again whenever the screen comes back into
  // view (REREAD-1), so a hold lifted or expired by someone else leaves this section. The
  // unread-after-wait rule below covers a reading already on screen as well as one never answered
  // (21E-F4). A read begun for another athlete lands nothing, nor does a hold read superseded by a newer one.
  //
  // CLEARANCE ANSWERS ARE ORDERED BY WHEN THE SERVER EVALUATED THEM (REREAD-6c, OVERWATCH 8064255892 and 8064555824
  // on #3013), not by when they were sent or arrived. landClearance below holds every rule for what a "cleared" may
  // replace; an answer that is not "cleared" is let through wherever there is doubt.
  const newestRead = useRef<ClearanceRead>({ seq: 0, sent: { wall: 0, steady: 0 }, out: false });
  // The newest read that failed or passed its wait.
  const overdueSeq = useRef(0);
  // The newest read sent when a read was refused. Nothing from it, or from any before it, is shown.
  const refusedSeq = useRef(0);
  // An answer other than "cleared" dropped for that: its time (null: it had none), and the newest read sent when it landed.
  const doubt = useRef<{ at: string | null; landed: number } | null>(null);
  const latest = useRef<LatestAnswer | null>(null);
  // The end date of every "cleared" received, taken or not. One that was evaluated later than the answer being taken, or
  // sent after it, still cuts it short.
  const endsReceived = useRef<{ seq: number; at: string; ends_at: string }[]>([]);
  // Whether the confirming read has been asked for since the last answer taken.
  const confirming = useRef(false);
  // How long the last "cleared" held back for a newer read took to arrive (0: none held back).
  const slowReply = useRef(0);
  // When the last answered read of each was sent (null: never), for "not checked since": a tablet that
  // slept with a read out must not date the reading from when it woke.
  const [holdAnsweredAt, setHoldAnsweredAt] = useState<number | null>(null);
  const [clearanceAnsweredAt, setClearanceAnsweredAt] = useState<number | null>(null);
  // Since when each reading has been asked for with nothing back (null: not waiting).
  const holdWaitingSince = useRef<Moment | null>(null);
  const clearanceWaitingSince = useRef<Moment | null>(null);
  // The clearance on screen, for the rules: state is a render behind.
  const shownClearance = useRef<ClearanceReading | undefined>(undefined);
  const showClearance = useCallback((reading: ClearanceReading) => {
    shownClearance.current = reading;
    setClearance(reading);
  }, []);
  const sendClearance = useCallback((): ClearanceRead => {
    newestRead.current = { seq: newestRead.current.seq + 1, sent: moment(), out: true };
    return newestRead.current;
  }, []);
  // A read that failed or passed its wait. It keeps the end date, so that goes on being asked; an answer from that
  // read or one sent after it stays up.
  const clearanceUnread = useCallback((read: ClearanceRead, endsAt: string | null) => {
    if (latest.current && latest.current.seq >= read.seq) return;
    showClearance({ ...CLEARANCE_UNREAD, ends_at: endsAt ?? shownClearance.current?.ends_at ?? null });
  }, [showClearance]);
  /** A refused read, whatever is on screen: a refusal has no server time, so it cannot be placed before an answer. */
  const clearanceRefused = useCallback((answer: ClearanceReading, endsAt: string | null) => {
    refusedSeq.current = newestRead.current.seq;
    // Nor is any of them waited for before the page asks again.
    slowReply.current = 0;
    setClearanceAnsweredAt(null);
    // The end date is kept, not shown, so the page still asks again at it.
    showClearance({ ...answer, ends_at: endsAt ?? shownClearance.current?.ends_at ?? null });
  }, [showClearance]);
  /**
   * An answer from before a refusal. It is never shown, but no "cleared" may stand against it: one evaluated before it
   * is unread and asked about once more (true), now or when it lands, and a sooner end date still cuts one short.
   */
  const dropClearance = useCallback((read: ClearanceRead, answer: ClearanceReading): boolean => {
    const last = latest.current;
    const shown = shownClearance.current;
    const at = answer.evaluated_at ?? null;
    const cleared = answer.clearance === 'cleared';
    if (cleared && !answer.ends_at) return false;
    if (cleared) endsReceived.current.push({ seq: read.seq, at: at ?? '', ends_at: answer.ends_at ?? '' });
    if (last && at && evaluatedAfter(answer, read.seq, last) < 0) return false;
    if (shown?.clearance === 'cleared') {
      if (cleared && soonerEnd(shown.ends_at, answer.ends_at) === shown.ends_at) return false;
      showClearance({ ...CLEARANCE_UNREAD, ends_at: shown.ends_at });
      return true;
    }
    if (!cleared) {
      const before = doubt.current;
      doubt.current = { at: before && at && (!before.at || before.at > at) ? before.at : at, landed: newestRead.current.seq };
    }
    return false;
  }, [showClearance]);
  /** Takes an answer or drops it. True: it is a "cleared" that must be confirmed, by a read sent now, before it is shown. */
  const landClearance = useCallback((read: ClearanceRead, answer: ClearanceReading): boolean => {
    const last = latest.current;
    const shown = shownClearance.current;
    const after = last ? evaluatedAfter(answer, read.seq, last) : 1;
    let endsAt = answer.ends_at;
    if (answer.clearance === 'cleared') {
      const at = answer.evaluated_at ?? '';
      endsReceived.current.forEach((other) => {
        if (other.at > at || other.seq > read.seq) endsAt = soonerEnd(endsAt, other.ends_at);
      });
      if (answer.ends_at) endsReceived.current.push({ seq: read.seq, at, ends_at: answer.ends_at });
      // Older than the answer taken last, and sent before it.
      if (last && after <= 0 && read.seq <= last.seq) return false;
      // Two that a "cleared" on screen may only be cut short by: one sent after it but with no later time (the server's
      // clock may have gone back), and one from before a read that is overdue (OVERWATCH 8066276959 on #3028).
      if (shown?.clearance === 'cleared' && (after <= 0 || read.seq < overdueSeq.current)) {
        if (endHasPassed(answer) || endHasPassed(shown)) {
          showClearance({ ...CLEARANCE_UNREAD, ends_at: endHasPassed(answer) ? answer.ends_at : shown.ends_at });
        } else {
          showClearance({ ...shown, ends_at: soonerEnd(shown.ends_at, answer.ends_at) });
        }
        return false;
      }
      if (last && after <= 0) return false;
      if (doubt.current && read.seq <= doubt.current.landed && !(doubt.current.at && at > doubt.current.at)) {
        doubt.current = null;
        return true;
      }
      const heldBack = () => { slowReply.current = Math.min(gone(read.sent), LONGEST_REPLY_MS); };
      // After any other answer it takes a second "cleared", from a read sent after the first one landed. That read is
      // asked for once: nothing but an answer taken ends the asking.
      if (last && !last.cleared && !confirming.current) {
        heldBack();
        confirming.current = true;
        return true;
      }
      // Only from the newest read: a newer one that is out, silent or failed may know better.
      if (shown?.clearance !== 'cleared' && newestRead.current.seq > read.seq) {
        heldBack();
        return false;
      }
    } else if (last && after <= 0 && read.seq <= last.landed
      && !(last.cleared ? after === 0 || !answer.evaluated_at || read.seq > last.seq : shown?.clearance === 'unavailable')) {
      // Dropped only when it has a time and is older by it, was not sent after the "cleared" it would replace, and
      // would not be an answer where the screen has none.
      return false;
    }
    confirming.current = false;
    slowReply.current = 0;
    clearanceWaitingSince.current = null;
    latest.current = {
      cleared: answer.clearance === 'cleared',
      at: last?.at && !(answer.evaluated_at && answer.evaluated_at > last.at) ? last.at : answer.evaluated_at ?? null,
      seq: read.seq,
      landed: newestRead.current.seq,
    };
    // A "cleared" asked for before its own end date and answered after it says nothing about now: unread,
    // until a read sent after that date answers. Nor does one cut short by a date that has passed.
    const taken = { ...answer, ends_at: endsAt };
    if (answeredPastItsEnd(answer, read.sent.wall) || (endsAt !== answer.ends_at && endHasPassed(taken))) {
      showClearance({ ...CLEARANCE_UNREAD, ends_at: endsAt });
      return false;
    }
    setClearanceAnsweredAt(read.sent.wall);
    showClearance(taken);
    return false;
  }, [showClearance]);
  // Clearance reads already out, and their waits, last as long as the section does. An older answer that
  // moves or removes the end date stops new ones being sent; it must not cancel a newer one that may say "not cleared".
  const sectionReads = useRef({ live: false, overdues: new Set<ReturnType<typeof setTimeout>>() });
  useEffect(() => {
    const reads = { live: true, overdues: new Set<ReturnType<typeof setTimeout>>() };
    sectionReads.current = reads;
    return () => {
      reads.live = false;
      reads.overdues.forEach((overdue) => clearTimeout(overdue));
    };
  }, [athleteId]);
  /**
   * Reads the clearance once: on opening and on return, at its end date (`due`), and once more if a "cleared"
   * must be confirmed. `settled` is called when it comes back. A newer return does not cancel it: its answer may still be the one evaluated last.
   */
  const readClearanceOnce = useCallback((due: string | null, firstWait = READ_WAIT_MS, settled?: () => void): Promise<void> => {
    const reads = sectionReads.current;
    const send = (endsAt: string | null, wait: number): Promise<void> => {
      const read = sendClearance();
      const unread = () => {
        if (read.seq <= refusedSeq.current) return;
        overdueSeq.current = Math.max(overdueSeq.current, read.seq);
        // The silence or failure of a read already out when an answer that is not "cleared" landed does not take that down.
        if (latest.current && !latest.current.cleared && read.seq <= latest.current.landed) return;
        clearanceUnread(read, endsAt);
      };
      const overdue = setTimeout(() => {
        reads.overdues.delete(overdue);
        if (reads.live) unread();
      }, wait);
      reads.overdues.add(overdue);
      // readTimedClearance never throws: whatever goes wrong is 'unavailable'.
      return readTimedClearance(athleteId).then((answer) => {
        clearTimeout(overdue);
        reads.overdues.delete(overdue);
        read.out = false;
        if (!reads.live) return;
        if (answer.refused) clearanceRefused(answer, endsAt);
        else if (read.seq <= refusedSeq.current) {
          if (answer.clearance !== 'unavailable' && dropClearance(read, answer)) void send(null, READ_WAIT_MS);
        } else if (answer.clearance === 'unavailable') unread();
        else if (landClearance(read, answer)) void send(null, READ_WAIT_MS);
      });
    };
    return send(due, firstWait).then(settled);
  }, [athleteId, clearanceRefused, clearanceUnread, dropClearance, landClearance, sendClearance]);
  const readBoth = useCallback(async (signal: AbortSignal) => {
    const askedAt = Date.now();
    holdWaitingSince.current ??= moment();
    clearanceWaitingSince.current ??= moment();
    const holdOverdue = setTimeout(() => {
      if (!signal.aborted) setHold('unavailable');
    }, waitLeft(holdWaitingSince.current));
    signal.addEventListener('abort', () => clearTimeout(holdOverdue), { once: true });
    const showHold = (found: ActiveHold | null | 'unavailable') => {
      if (signal.aborted) return;
      clearTimeout(holdOverdue);
      holdWaitingSince.current = null;
      if (found !== 'unavailable') setHoldAnsweredAt(askedAt);
      setHold(found);
    };
    const holdRead = readActiveHold(athleteId).then(showHold, () => showHold('unavailable'));
    const clearanceRead = readClearanceOnce(null, waitLeft(clearanceWaitingSince.current), () => {
      if (!signal.aborted) clearanceWaitingSince.current = null;
    });
    await Promise.all([holdRead, clearanceRead]);
  }, [athleteId, readClearanceOnce]);
  useRereadOnReturn(readBoth);

  // The board's rule for which clearance is read again at its end date: one in
  // force, or one whose re-read failed and kept the date.
  const endsAt = clearance?.ends_at && (clearance.clearance === 'cleared' || clearance.clearance === 'unavailable')
    ? clearance.ends_at
    : null;
  useEffect(() => {
    if (!endsAt) return undefined;
    return whenPassed(endsAt, () => {
      // An answer has just moved or removed this date, and the screen is about to catch up.
      if (shownClearance.current?.ends_at !== endsAt) return;
      // A "cleared" was held back for a newer read that is still out. Asking again now would hold that one's answer back
      // too, and so on for ever, so it is first given as long as the last answer took.
      if (newestRead.current.out && slowReply.current > 0 && waitLeft(newestRead.current.sent, slowReply.current) > 0) return;
      void readClearanceOnce(endsAt);
    });
  }, [endsAt, readClearanceOnce]);

  const reading = hold === undefined ? undefined : clearance;
  const badge = reading ? clearanceBadge(reading) : null;

  return (
    <section id="training-hold" aria-busy={reading === undefined} className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
      <h2 className="t-command text-[length:var(--t-lg)]">Training Hold</h2>
      {/* The board's voice for an athlete's name: this line says whose clearance and hold these are, and
          t-label (--bone-400) measured about 3:1 on the clinic leather (tablet review, rendered). */}
      <p className="t-body mt-[var(--s1)] font-semibold">{name}</p>
      {reading && badge && (
        <div data-clearance className="mt-[var(--s3)]">
          {/* The board's badge and dates for this athlete's clearance. Setting it is the board's. */}
          <div className="flex flex-wrap items-center gap-[var(--s3)]">
            <span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{badge.label}</span>
            {reading.effective_at ? (
              <span className="t-data">since {formatGymDateNumeric(reading.effective_at)}</span>
            ) : null}
            {reading.expired_at && formatGymDateNumeric(reading.expired_at) ? (
              <span className="t-data">expired {formatGymDateNumeric(reading.expired_at)}</span>
            ) : null}
          </div>
          {reading.clearance === null && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">No clearance record on file.</p>
          )}
          {reading.clearance === 'cleared_expired' && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
              This clearance passed its end date, so it no longer counts.
            </p>
          )}
          {reading.refused && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
              {reading.refused === 'signed_out'
                ? 'Your session has ended. Sign in again to see this clearance.'
                : 'Your account cannot read this athlete’s clearance right now.'}{' '}
              Unknown is not cleared.
            </p>
          )}
          {reading.clearance === 'unavailable' && !reading.refused && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
              Clearance could not be read just now. Unknown is not cleared — check again before making a call that
              depends on it.
            </p>
          )}
          {reading.clearance === 'unavailable' && clearanceAnsweredAt !== null && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{notCheckedSince('Clearance', clearanceAnsweredAt)}</p>
          )}
        </div>
      )}
      {reading && hold === 'unavailable' && (
        <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
          Training hold could not be read just now. Unknown is not “no hold” — check again before making a call
          that depends on it.
        </p>
      )}
      {reading && hold === 'unavailable' && holdAnsweredAt !== null && (
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{notCheckedSince('Training hold', holdAnsweredAt)}</p>
      )}
      {reading && hold && hold !== 'unavailable' && (
        <div data-refusal-stamp="training_hold" className="mt-[var(--s3)]">
          {/* The board's mark and words for a hold. No lift here: that is the board's. */}
          <span className="stamp stamp--brass stamp--flat stamp--kiosk">
            <i aria-hidden="true">{TRAINING_HOLD_GLYPH}</i>
            <span>{TRAINING_HOLD_LABEL}</span>
          </span>
          <div className="mat-paper mt-[var(--s2)] rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-700)] p-[var(--s3)]">
            <p className="t-eyebrow">Active Training Hold — {hold.scope.replaceAll('_', ' ')}</p>
            <p className="t-body mt-[var(--s2)]">{hold.athlete_explanation}</p>
            <p className="t-label mt-[var(--s2)]">
              Lifts when:{' '}
              {hold.lift_condition_text
                || 'Not written down — all this athlete is told is to ask whoever placed the hold. Tell them what ends it.'}
            </p>
          </div>
        </div>
      )}
      {reading && (
        <div className="mt-[var(--s3)]">
          <Link href={CLEARANCE_BOARD_PAGE} className="btn btn--ghost"
            onClick={(event) => { if (isPlainClick(event)) handOffArrivalAthlete(athleteId, CLEARANCE_BOARD_PAGE); }}>
            Clearance Board
          </Link>
        </div>
      )}
    </section>
  );
}

export default function AthleteSafetyPage() {
  const [roster, setRoster] = useState<RosterAthlete[] | null>(null);
  // The roster could not be read: the page says so and offers no pick (as the
  // Medical Restrictions page did), rather than "Loading roster..." for ever.
  const [rosterFailed, setRosterFailed] = useState(false);
  const [athleteId, setAthleteId] = useState('');
  // "Find an athlete" narrows the pick, as on the Clearance Board (AS-5 Q8 = A).
  const [findText, setFindText] = useState('');
  // An athlete handed over by a link, taken once (a second effect run must not take it again).
  const arrivalRef = useRef<string | null | undefined>(undefined);
  // The section an old address asked for, opened once the athlete's injuries are read.
  const scrollToRef = useRef<string | null | undefined>(undefined);
  const [injuries, setInjuries] = useState<Injury[] | null>(null);
  const [candidates, setCandidates] = useState<Candidates>(NO_CANDIDATES);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean; title?: string } | null>(null);
  // True while the injuries of the athlete on screen are being read again with the list kept up.
  const [rereading, setRereading] = useState(false);
  // True while a Return plan block has a write in flight. With `busy` and
  // `rereading` it locks the athlete picker and every save on the page, so a
  // block's answer always comes back to the athlete and the list it was sent from.
  const [blockBusy, setBlockBusy] = useState(false);
  // True while the Medical Restrictions panel has a write out: the pick is
  // locked then too, so its answer is never lost by moving to another athlete.
  const [panelBusy, setPanelBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  // The athlete on screen now. A reply that arrives for an athlete no longer
  // selected is dropped, so one child's injuries never show under another's name.
  const current = useRef('');
  // A refused return-plan start's typing, by injury, for the athlete on
  // screen: the block remounts when another coach's plan is linked first, and
  // this is what keeps the typing until the coach clears it or leaves the
  // athlete (HOLDFORM-1 PR c, 20G-F6).
  const [keptStarts, setKeptStarts] = useState<Record<string, PlanDraft>>({});
  /* ONE ENTRY, ONE INJURY (P3, OD-2026-11-19-009 "Failed saves"). The key of the
     Record injury entry on screen: made on its first press, sent on every press of
     it, so a press after a save whose answer was lost is answered with the injury
     the first one recorded instead of recording it twice (athleteInjuries.ts).
     Page memory only, never stored on the device. Dropped once the record is
     confirmed saved, and whenever a new entry starts: another athlete, an Edit,
     Cancel, or any save that empties the form. It also holds every press sent
     under it and the injuries listed before the first, so any later read that
     lists one of those presses is a confirmed save of the entry (OVERWATCH
     7399446355, the check #2400 and #2446 made; #2457 GO). */
  const recordKey = useRef<{ athleteId: string; key: string | null; before: Set<string> | null; sent: SentInjury[] } | null>(null);
  // The form as it stands now, for a read that lands after it was typed in.
  const formNow = useRef<Form>(EMPTY_FORM);
  useEffect(() => {
    formNow.current = form;
  }, [form]);
  // The injury open in Edit now, for an answer that lands after the press.
  const editingNow = useRef<string | null>(null);
  useEffect(() => {
    editingNow.current = editing;
  }, [editing]);
  const fail = (text: string) => setMessage({ text, error: true });

  // `keep`: a re-read of the athlete already on screen leaves the list mounted,
  // so what a coach has half-typed in a Return plan block survives saving
  // something else. A list that could not be read again is taken down, never
  // left on screen as if it were current.
  // `said`: what a Return plan block answered just before this re-read. It is
  // repeated on the page whenever the re-read takes that block off the screen
  // (the list could not be read, the injury left it, or a refused start's
  // injury now carries another plan), so an answer is never replaced by silence.
  const load = useCallback(async (id: string, keep = false, said: ({ injuryId: string } & Outcome) | null = null) => {
    const clear = () => { setInjuries(null); setCandidates(NO_CANDIDATES); };
    if (!keep) clear();
    if (!id) return;
    setRereading(keep);
    const lost = (text: string) => {
      if (current.current !== id) return;
      clear();
      setMessage(said
        ? { text: `${said.text} After that, the injuries could not be read again: ${text}`, error: true, title: SAID_TITLE[said.kind] }
        : { text, error: true });
    };
    try {
      const read = await withinLimit(async (signal) => {
        const res = await fetch(`${apiBase()}/api/pilot/coach/injuries?athlete_id=${encodeURIComponent(id)}`, {
          method: 'GET', credentials: 'include', signal,
        });
        return res.ok
          ? { failed: null, payload: (await res.json()) as { injuries?: unknown; candidates?: Candidates } }
          : { failed: await errorOf(res, 'Injuries could not be loaded.'), payload: null };
      });
      if (read.failed !== null || !read.payload) {
        lost(read.failed ?? 'Injuries could not be loaded.');
        return;
      }
      const payload = read.payload;
      if (current.current !== id) return;
      if (!Array.isArray(payload.injuries)) throw new Error('shape');
      const list = payload.injuries as Injury[];
      const offered = payload.candidates ?? NO_CANDIDATES;
      setInjuries(list);
      setCandidates(offered);
      let blockSaid: { text: string; error: boolean; title?: string } | null = null;
      if (said && said.kind !== 'saved') {
        const wanted = said.injuryId;
        const now = list.find((i) => i.injury_id === wanted);
        if (!now || (said.kind === 'refused' && now.linked_rtt_plan_id)) {
          // The route links after it creates, so even a refused start can have left a plan: name any that is loose.
          const loose = loosePlansOf(list, offered);
          blockSaid = {
            text: loose.length ? `${said.text} Return plans for this athlete not linked to an injury listed here: ${loose.join('; ')}.` : said.text,
            error: true, title: SAID_TITLE[said.kind],
          };
        }
      }
      // A read that lists a press of the Record injury entry still open is a
      // confirmed save of it: the entry ends, said as saved, or with the change
      // made in the form since said not saved.
      const kept = recordKey.current;
      // Only with a key: without one, each press can record its own injury, so a
      // listed press proves nothing about the entry as a whole.
      const landed = kept && kept.key && kept.athleteId === id && kept.before
        ? list.find((i) => !kept.before!.has(i.injury_id) && kept.sent.some((s) => listedAs(i, s))) ?? null
        : null;
      if (kept && landed) {
        recordKey.current = null;
        const line = savedLine(kept.sent, sentOf(formNow.current), landed);
        setForm(EMPTY_FORM);
        blockSaid = blockSaid ? { ...blockSaid, text: `${blockSaid.text} ${line}` } : { text: line, error: false };
      }
      if (blockSaid) setMessage(blockSaid);
    } catch {
      lost('Injuries could not be loaded.');
    } finally {
      setRereading(false);
    }
  }, []);

  const choose = useCallback((id: string) => {
    current.current = id;
    recordKey.current = null;
    setKeptStarts({});
    setAthleteId(id);
    setForm(EMPTY_FORM);
    setEditing(null);
    setMessage(null);
    void load(id);
  }, [load]);

  useEffect(() => {
    if (arrivalRef.current === undefined) arrivalRef.current = takeArrivalAthlete(ATHLETE_SAFETY_PAGE);
    if (scrollToRef.current === undefined) {
      const wanted = window.location.hash.slice(1);
      scrollToRef.current = SECTIONS.includes(wanted) ? wanted : null;
    }
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, { method: 'GET', credentials: 'include' });
        const payload = res.ok ? ((await res.json()) as { items?: unknown } | null) : null;
        if (!payload || !Array.isArray(payload.items)) throw new Error('roster');
        const all = payload.items as RosterAthlete[];
        // The roster is the whole gym; offer only the athletes the injury route
        // will open for this person (for a coach, every live athlete of their
        // own gym since issue #1480).
        const allowedRes = await fetch(`${apiBase()}/api/pilot/coach/injuries`, {
          method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'accessible_athletes', athlete_ids: all.map((a) => a.athlete_id) }),
        });
        const allowed = allowedRes.ok ? ((await allowedRes.json()) as { athlete_ids?: unknown } | null) : null;
        if (!allowed || !Array.isArray(allowed.athlete_ids)) throw new Error('roster');
        const ids = new Set(allowed.athlete_ids as string[]);
        const offered = all.filter((a) => ids.has(a.athlete_id));
        setRoster(offered);
        // The handed-over athlete is chosen only if this list, the server's
        // answer to whom this person may open, holds them.
        const arriving = arrivalRef.current;
        arrivalRef.current = null;
        if (arriving && offered.some((a) => a.athlete_id === arriving)) choose(arriving);
      } catch {
        setRosterFailed(true);
        setMessage({ text: 'Your roster could not be loaded. Reload to try again.', error: true, title: 'Not loaded' });
      }
    })();
  }, [choose]);

  const post = async (body: Record<string, unknown>, done: string, pressed: SentInjury | null = null) => {
    // The Record injury entry this press belongs to (none for an update).
    const kept = body.action === 'record' ? recordKey.current : null;
    // The athlete this press was sent for: an answer never changes another athlete's form.
    const sentFor = current.current;
    setBusy(true);
    setMessage(null);
    try {
      // 15 seconds, then a lost reply (INJWORDS-1). A server or gateway error
      // (500 and up) is a lost reply too: it may have saved. Only a 4xx is a refusal.
      const { res, refused } = await withinLimit(async (signal) => {
        const answer = await fetch(`${apiBase()}/api/pilot/coach/injuries`, {
          method: 'POST', credentials: 'include', signal,
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        if (answer.ok || answer.status >= 500) return { res: answer, refused: null };
        return { res: answer, refused: (await answer.json().catch(() => null)) as { error?: unknown; code?: unknown } | null };
      });
      if (res.status >= 500) throw new Error('server error');
      if (!res.ok) {
        // This entry's own key has already recorded an injury: the key is this entry's
        // alone, so an earlier press of it landed though its answer was lost, and was
        // changed since (here or elsewhere). That is a confirmed save, as
        // SessionStaffNotesPanel takes its own key's refusal: said as saved, the entry
        // ends, and the list read now shows the injury as it stands.
        // If the form was changed after an earlier press, that change did not save,
        // and the line says so: the list read now shows the injury as recorded.
        if (body.action === 'record' && refused?.code === 'ATHLETE_INJURY_REQUEST_KEY_REUSED') {
          recordKey.current = null;
          // Judged against the form as it stands now: it can change between two
          // presses of one entry (after a lost answer), never while one is out.
          setMessage({ text: savedLine(kept?.sent ?? [], sentOf(formNow.current), null), error: false });
          setForm(EMPTY_FORM);
          setEditing(null);
          await load(current.current, true);
          return;
        }
        fail(typeof refused?.error === 'string' && refused.error ? refused.error : 'That was not saved.');
        return;
      }
      if (body.action === 'mark_entered_in_error') {
        // Only the injury marked leaves the list. A half-written new injury, an
        // open Edit of another injury and the Record entry's key stay (4D-F2);
        // an Edit of the injury marked ends, as that record is gone.
        if (current.current === sentFor && editingNow.current === body.injury_id) {
          setForm(EMPTY_FORM);
          setEditing(null);
        }
        setMessage({ text: done, error: false });
        await load(current.current, true);
        return;
      }
      if (body.action === 'record') recordKey.current = null;
      if (current.current !== sentFor) {
        // Another athlete is on screen: their form is left alone.
        setMessage({ text: done, error: false });
        await load(current.current, true);
        return;
      }
      // The form's fields are locked while a save is out (36-F6, OVERWATCH on
      // #2737), so the form is what was sent: it ends, and a new entry never
      // becomes an edit of a saved record unless the coach presses Edit.
      setMessage({ text: done, error: false });
      setForm(EMPTY_FORM);
      setEditing(null);
      await load(current.current, true);
    } catch {
      /* No usable answer: whether it saved is not known. Read the list again
         BEFORE inviting a retry (SAVEFAIL-2 P2). The form, and a record's key, are
         kept unless the read shows it saved, so a retry of a record that landed is
         answered with that injury, not recorded twice (P3). */
      const id = current.current;
      // A record is judged against the list as it stood before this entry's first press.
      const before = kept?.before ?? (injuries ? new Set(injuries.map((i) => i.injury_id)) : null);
      let list: Injury[] | null = null;
      try {
        const payload = await withinLimit(async (signal) => {
          const res = await fetch(`${apiBase()}/api/pilot/coach/injuries?athlete_id=${encodeURIComponent(id)}`, {
            method: 'GET', credentials: 'include', signal,
          });
          return res.ok ? ((await res.json()) as { injuries?: unknown; candidates?: Candidates } | null) : null;
        });
        if (payload && Array.isArray(payload.injuries) && current.current === id) {
          list = payload.injuries as Injury[];
          setInjuries(list);
          setCandidates(payload.candidates ?? NO_CANDIDATES);
        }
      } catch {
        list = null;
      }
      if (body.action === 'mark_entered_in_error') {
        // Say what the list shows, not that this press did it: another person
        // may have marked it (4D-F2 follow-up, OVERWATCH on #2732).
        const listed = list ? list.some((i) => i.injury_id === body.injury_id) : null;
        if (listed === false) {
          if (current.current === sentFor && editingNow.current === body.injury_id) {
            setForm(EMPTY_FORM);
            setEditing(null);
          }
          setMessage({ text: 'The connection dropped, and the screen checked again: this injury is no longer listed.', error: false });
        } else if (listed === true) {
          fail('The connection dropped, and the screen checked again: this injury is still listed. Mark it again if it was entered in error.');
        } else {
          fail('The connection dropped. It is not known whether this injury was marked as entered in error, and the screen could not check. Look at the list before you mark it again.');
        }
        return;
      }
      let outcome: RecheckOutcome = 'unknown';
      let landed: Injury | null = null;
      let shownOld = false;
      if (list) {
        const sent = body as Record<string, unknown>;
        const matches = (i: Injury) => LISTED_FIELDS.every((k) => String(i[k] ?? '') === String(sent[k] ?? ''));
        if (sent.action === 'update') {
          // Every field the update sent, not six of them (4D-F1): an edit of only
          // Expected back, Returned on or a link reads saved only when it shows.
          const now = list.find((i) => i.injury_id === sent.injury_id);
          // A list that was read and does not show the change is said as that,
          // not as a read that failed (36-F11).
          if (now && pressed && listedIsForm(now, pressed)) outcome = 'saved';
          else shownOld = true;
        } else if (before) {
          // "Did not save" only when nothing new is on the list at all: a new
          // row that differs in a trimmed word is not proof it did not save.
          // With a key, any press of this entry counts, not only this one: an
          // earlier, different press may be the one that saved. Without one,
          // each press can record its own injury, so only this press is looked for.
          const added = list.filter((i) => !before.has(i.injury_id));
          landed = added.find((i) => (kept?.key ? kept.sent.some((s) => listedAs(i, s)) : matches(i))) ?? null;
          outcome = landed ? 'saved' : added.length === 0 ? 'not_saved' : 'unknown';
        }
      }
      if (outcome === 'saved') {
        recordKey.current = null;
        // The form closes and the line says what saved (OVERWATCH 7399446355).
        // With a key, it is judged against the form as it stands now: an earlier
        // press of this entry may be the one that saved, and the form may have
        // changed between presses. Without one, the press that saved is this one.
        setMessage({
          text: kept?.key ? savedLine(kept.sent, sentOf(formNow.current), landed) : recheckLine('the injury record', 'saved'),
          error: false,
        });
        setForm(EMPTY_FORM);
        setEditing(null);
      } else if (shownOld) {
        fail(CHANGE_NOT_SHOWN);
      } else {
        fail(recheckLine('the injury record', outcome));
      }
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    // The full record every time: an update replaces the record with what is sent.
    const fields = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? null : v]));
    if (!editing && recordKey.current?.athleteId !== athleteId) {
      recordKey.current = {
        athleteId,
        key: typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null,
        before: injuries ? new Set(injuries.map((i) => i.injury_id)) : null,
        sent: [],
      };
    }
    if (!editing) recordKey.current?.sent.push(sentOf(form));
    const key = editing ? null : recordKey.current?.key ?? null;
    void post(
      editing
        ? { action: 'update', injury_id: editing, ...fields }
        : { action: 'record', athlete_id: athleteId, ...fields, ...(key ? { request_key: key } : {}) },
      editing ? 'Injury updated.' : 'Injury recorded.',
      sentOf(form),
    );
  };

  // Locked while a save of the form is out (36-F6): nothing is typed during a
  // save, so nothing typed is lost and the answer always finds what was sent.
  const field = (key: keyof Form) => ({
    id: `injury-${key}`,
    value: form[key],
    disabled: busy,
    onChange: (e: { target: { value: string } }) => { if (!busy) setForm((f) => ({ ...f, [key]: e.target.value })); },
  });

  // Once, after the athlete's injuries are read, so the sections above are in place.
  useEffect(() => {
    const wanted = scrollToRef.current;
    if (!athleteId || injuries === null || !wanted) return;
    scrollToRef.current = null;
    document.getElementById(wanted)?.scrollIntoView?.({ block: 'start' });
  }, [athleteId, injuries]);

  const findQuery = findText.trim().toLowerCase();
  // The athlete already chosen stays offered, so the pick never reads blank.
  const offered = (roster ?? []).filter(
    (a) => !findQuery || a.athlete_id === athleteId || (a.full_name ?? '').toLowerCase().includes(findQuery),
  );
  const matching = (roster ?? []).filter((a) => (a.full_name ?? '').toLowerCase().includes(findQuery)).length;

  const planLinked = form.linked_rtt_plan_id !== '';
  // Shown where a new plan would be started, so a second one is not started blind.
  const loosePlans = loosePlansOf(injuries ?? [], candidates);
  const locked = busy || rereading || blockBusy || panelBusy;
  // Said under each section's heading, so the athlete is named wherever the page opens.
  const chosen = (roster ?? []).find((a) => a.athlete_id === athleteId);
  const chosenName = chosen ? chosen.full_name || chosen.athlete_id : '';
  // OD-2026-10-07-008: the guardian link goes dormant at 18, so a post to an adult's family page reaches
  // no guardian. No roster row, or no readable dob, counts as a minor (OD-2026-10-04-010).
  const chosenIsAdult = !!chosen && !isMinor(chosen.dob, new Date());

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/athlete-safety" allowedRoles={['coach', 'admin']} room="clinic" showShellHeader={false}>
      <div className="mx-auto max-w-4xl">
        <div className="mat-wood mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]">
          <p className="t-eyebrow text-[color:var(--brass-200)]">Sports Medicine</p>
          <h1 className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]" style={{ fontSize: 'var(--t-2xl)' }}>
            Athlete Safety
          </h1>
          <ClusterNav cluster="clinic" />
        </div>

        {message?.error && (
          <div className="alert alert--warning mb-[var(--s4)]" role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              {/* Inline size: .alert-title/.alert-msg are unlayered fixed sizes the kiosk type floor (layout.tsx) does not reach. */}
              <p className="alert-title" style={{ fontSize: 'var(--t-md)', lineHeight: 1.25 }}>{message.title ?? 'Not done'}</p>
              <p className="alert-msg" style={{ fontSize: 'var(--t-md)' }}>{message.text}</p>
            </div>
          </div>
        )}
        {message && !message.error && <p className="t-body mb-[var(--s4)]" role="status">{message.text}</p>}

        {!rosterFailed && (
        <div className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
        {roster && roster.length > 0 && (
          <div className="field mb-[var(--s4)]">
            {/* The Clearance Board's Find box and count, in the same words. */}
            <label className="t-label" htmlFor="athlete-safety-find">Find an athlete</label>
            <input id="athlete-safety-find" type="search" className="input input--kiosk" value={findText}
              onChange={(e) => setFindText(e.target.value)} autoComplete="off" />
            <p aria-live="polite" className="t-label text-[color:var(--bone-400)]">
              {findQuery
                ? `${matching} of ${roster.length} ${roster.length === 1 ? 'athlete matches' : 'athletes match'}.`
                : `${roster.length} ${roster.length === 1 ? 'athlete' : 'athletes'}.`}
            </p>
          </div>
        )}
        <div className="field">
          <label className="t-label" htmlFor="injury-athlete">Athlete</label>
          <select id="injury-athlete" className="select input--kiosk" value={athleteId} onChange={(e) => choose(e.target.value)} disabled={!roster || locked}>
            <option value="">{!roster ? 'Loading roster...' : roster.length ? 'Choose an athlete' : 'No athletes in your gym'}</option>
            {offered.map((a) => (
              <option key={a.athlete_id} value={a.athlete_id}>{a.full_name || a.athlete_id}</option>
            ))}
          </select>
        </div>
        </div>
        )}

        {athleteId && <TrainingHoldSection key={athleteId} athleteId={athleteId} name={chosenName} />}

        {athleteId && (
        <section id="injury-record" className="mb-[var(--s5)]">
        <div className="mat-leather mb-[var(--s3)] rounded-[var(--r-lg)] p-[var(--s4)]">
          <h2 className="t-command text-[length:var(--t-lg)]">Injury Record</h2>
          <p className="t-label mt-[var(--s1)]">{chosenName}</p>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            Record what the athlete, a parent, a coach or a clinician reported, and say which. This is a record, not a
            diagnosis, and it does not stop training: place a Training Hold for that, then link it here.
          </p>
        </div>
        {injuries === null && !message && <p className="working">Loading injuries...</p>}

        {injuries && (
          <section aria-label="Injuries" aria-busy={rereading} className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
            {rereading && <p className="t-body mb-[var(--s3)]" role="status">Reading the injuries again…</p>}
            {injuries.length === 0 ? (
              <p className="t-body">No injuries recorded for this athlete.</p>
            ) : (
              <ul className="grid gap-[var(--s3)]">
                {injuries.map((i) => {
                  const expected = i.linked_rtt_plan_id ? i.plan_earliest_return_date : i.expected_return_date;
                  return (
                    <li key={i.injury_id} className="border-b border-[var(--hide-700)] pb-[var(--s3)]">
                      <p className="t-label">
                        {day(i.injury_date)} · {words(i.body_area)} · {TYPES[i.injury_type] ?? i.injury_type} · {CONTEXTS[i.context] ?? i.context}
                      </p>
                      <p className="t-body">{REPORTED_BY[i.reported_by] ?? i.reported_by}</p>
                      {expected && (
                        <p className="t-body">
                          Expected back {day(expected)}{i.linked_rtt_plan_id ? ' (from the return-to-training plan)' : ''}
                        </p>
                      )}
                      {i.returned_on && (
                        <p className="t-body">Returned {day(i.returned_on)} · {daysBetween(i.injury_date, i.returned_on)} days lost</p>
                      )}
                      {i.staff_note && <p className="t-body">Staff note: {i.staff_note}</p>}
                      <ReturnPlanBlock key={i.linked_rtt_plan_id ?? 'none'} athleteId={athleteId} planId={i.linked_rtt_plan_id}
                        injuryId={i.injury_id} injuryDate={i.injury_date} expectedBack={i.expected_return_date}
                        editing={editing === i.injury_id} pageBusy={locked} loosePlans={loosePlans} onSending={setBlockBusy}
                        onChanged={(tried) => void load(current.current, true, { injuryId: i.injury_id, ...tried })}
                        keptStart={keptStarts[i.injury_id] ?? null}
                        onKeepStart={(draft) => setKeptStarts((kept) => {
                          const next = { ...kept };
                          if (draft) next[i.injury_id] = draft;
                          else delete next[i.injury_id];
                          return next;
                        })} />
                      <div className="mt-[var(--s2)] flex gap-[var(--s2)]">
                        <button type="button" className="btn btn--ghost" disabled={locked}
                          onClick={() => { recordKey.current = null; setEditing(i.injury_id); setForm(formFrom(i)); setMessage(null); }}>
                          Edit
                        </button>
                        <button type="button" className="btn btn--ghost" disabled={locked}
                          onClick={() => { if (window.confirm('Mark this injury as entered in error? It leaves the list.')) void post({ action: 'mark_entered_in_error', injury_id: i.injury_id }, 'Marked as entered in error.'); }}>
                          Entered in error
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {injuries && (
          <form aria-label={editing ? 'Edit injury' : 'Record an injury'} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]"
            onSubmit={(e) => { e.preventDefault(); save(); }}>
            <h3 className="t-label mb-[var(--s3)]">{editing ? 'Edit injury' : 'Record an injury'}</h3>
            <div className="grid gap-[var(--s3)] sm:grid-cols-2">
              <div className="field"><label className="t-label" htmlFor="injury-injury_date">Date of injury</label>
                <input type="date" className="input" required {...field('injury_date')} /></div>
              <div className="field"><label className="t-label" htmlFor="injury-body_area">Body area</label>
                <select className="select" {...field('body_area')}>
                  {BODY_AREAS.map((a) => <option key={a} value={a}>{words(a)}</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-injury_type">Type</label>
                <select className="select" {...field('injury_type')}>
                  {Object.entries(TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-context">When</label>
                <select className="select" {...field('context')}>
                  {Object.entries(CONTEXTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-reported_by">Who it came from</label>
                <select className="select" {...field('reported_by')}>
                  {Object.entries(REPORTED_BY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-expected_return_date">Expected back</label>
                <input type="date" className="input" {...field('expected_return_date')} disabled={planLinked || busy} />
                {planLinked && <p className="t-muted">The linked return-to-training plan holds this date.</p>}</div>
              <div className="field"><label className="t-label" htmlFor="injury-returned_on">Returned on</label>
                <input type="date" className="input" {...field('returned_on')} /></div>
            </div>
            <div className="field mt-[var(--s3)]"><label className="t-label" htmlFor="injury-staff_note">Staff note (what was reported or stated; staff only)</label>
              <textarea className="textarea" rows={2} maxLength={2000} {...field('staff_note')} /></div>
            <div className="mt-[var(--s3)] grid gap-[var(--s3)] sm:grid-cols-2">
              <div className="field"><label className="t-label" htmlFor="injury-linked_rtt_plan_id">Return-to-training plan</label>
                <select className="select" {...field('linked_rtt_plan_id')}
                  onChange={(e) => { if (!busy) setForm((f) => ({ ...f, linked_rtt_plan_id: e.target.value, expected_return_date: e.target.value ? '' : f.expected_return_date })); }}>
                  <option value="">None</option>
                  {keepCurrent(form.linked_rtt_plan_id, candidates.plans.map((p) => p.plan_id))}
                  {candidates.plans.map((p) => <option key={p.plan_id} value={p.plan_id}>{words(p.triggering_event)} {day(p.event_date)} ({p.status})</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-linked_hold_id">Training hold</label>
                <select className="select" {...field('linked_hold_id')}>
                  <option value="">None</option>
                  {keepCurrent(form.linked_hold_id, candidates.holds.map((h) => h.hold_id))}
                  {candidates.holds.map((h) => <option key={h.hold_id} value={h.hold_id}>{words(h.scope)} {stamp(h.placed_at)} ({h.status})</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-linked_clearance_status_id">Clearance record</label>
                <select className="select" {...field('linked_clearance_status_id')}>
                  <option value="">None</option>
                  {keepCurrent(form.linked_clearance_status_id, candidates.clearances.map((c) => c.status_id))}
                  {candidates.clearances.map((c) => <option key={c.status_id} value={c.status_id}>{words(c.status)} {stamp(c.effective_at)}</option>)}
                </select></div>
              <div className="field"><label className="t-label" htmlFor="injury-linked_pain_report_id">Athlete&apos;s pain report</label>
                <select className="select" {...field('linked_pain_report_id')}>
                  <option value="">None</option>
                  {keepCurrent(form.linked_pain_report_id, candidates.painReports.map((n) => n.near_miss_id))}
                  {candidates.painReports.map((n) => <option key={n.near_miss_id} value={n.near_miss_id}>{painScoreLabel(n.pain_score)} {stamp(n.created_at)}</option>)}
                </select></div>
            </div>
            <div className="mt-[var(--s4)] flex gap-[var(--s2)]">
              <button type="submit" className="btn" disabled={locked}>{editing ? 'Save changes' : 'Record injury'}</button>
              {editing && (
                <button type="button" className="btn btn--ghost" disabled={locked} onClick={() => { recordKey.current = null; setEditing(null); setForm(EMPTY_FORM); }}>
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}
        </section>
        )}

        {athleteId && (
          <section id="medical-restrictions" className="mb-[var(--s5)]">
            <div className="mat-leather mb-[var(--s3)] rounded-[var(--r-lg)] p-[var(--s4)]">
              <h2 className="t-command text-[length:var(--t-lg)]">Medical Restrictions</h2>
              <p className="t-label mt-[var(--s1)]">{chosenName}</p>
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                USA Boxing medical restrictions: from a ringside Restriction Affidavit, a training knockout or
                concussion, or another source. The app stores the dates, not the documents.
              </p>
            </div>
            <MedicalRestrictionsPanel key={athleteId} athleteId={athleteId} onBusy={setPanelBusy} />
          </section>
        )}

        {athleteId && (
          <section id={POST_TO_FAMILY_SECTION} className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
            <h2 className="t-command text-[length:var(--t-lg)]">Post to the Family&apos;s Page</h2>
            <p className="t-label mt-[var(--s1)] mb-[var(--s3)]">{chosenName}</p>
            <FamilyNotesPosted athleteId={athleteId} refreshKey={0} />
            {/* The post itself is written on the Decision Loop (AS-5 Q7b = A). Not offered for an adult. */}
            {!chosenIsAdult && (
              <Link href={`${DECISION_LOOP_PAGE}#${POST_TO_FAMILY_SECTION}`} className="btn btn--ghost mt-[var(--s3)]"
                onClick={(event) => { if (isPlainClick(event)) handOffArrivalAthlete(athleteId, DECISION_LOOP_PAGE); }}>
                Post to the Family&apos;s Page
              </Link>
            )}
          </section>
        )}

        {/* Holds and clearance are placed, lifted and set on the board (AS-5 Q2 = A). With an athlete
            chosen, the link is in the Training Hold section and opens the board on them. */}
        {!athleteId && (
          <div className="mt-[var(--s5)]">
            <Link href={CLEARANCE_BOARD_PAGE} className="btn btn--ghost">Clearance Board</Link>
          </div>
        )}
        <WorkAxis />
      </div>
    </RoleStandaloneView>
  );
}
