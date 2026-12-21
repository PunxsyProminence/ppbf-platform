'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import { TRAINING_HOLD_GLYPH, TRAINING_HOLD_LABEL } from '@/components/RefusalStamp';
import { formatGymDateNumeric, formatGymTimeOfDay } from '@/src/lib/gymTime';
import { isMinor } from '@/src/lib/minorAge';
import WorkAxis from '@/components/WorkAxis';
import PastTrainingHolds from '@/components/PastTrainingHolds';
import ArmedButton from '@/components/ArmedButton';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { SaveRefusal, connectionDroppedLine, isConnectionDrop } from '@/components/saveFailureWords';
import ClusterNav from '@/components/ClusterNav';
import {
  HOLD_REREAD_BATCH,
  HOLD_REREAD_CONCURRENCY,
  chooseRowsToReread,
  holdIsOldEnoughToMark,
  inBatches,
  runLimited,
  useClockNow,
} from '@/components/holdReread';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import {
  HoldReadRefused,
  clearanceBadge,
  isActiveHold,
  readActiveHold,
  readClearance,
  whenPassed,
  type ActiveHold,
  type ClearanceReading,
  type ClearanceValue,
} from '@/components/clearanceReading';
import {
  ATHLETE_SAFETY_PAGE,
  CLEARANCE_BOARD_PAGE,
  DECISION_LOOP_PAGE,
  POST_TO_FAMILY_SECTION,
  handOffArrivalAthlete,
  isPlainClick,
  takeArrivalAthlete,
} from '@/components/decisionLoopArrival';

// The coach's clearance board (owner decision 2026-08-15): clearance status
// and active training holds with athlete-safe explanations ONLY.
//
// What this page deliberately does NOT show, and must never grow: diagnoses,
// clinical notes, restriction detail, source references, or any reason beyond
// what the athlete themselves reads. The medical-status route legitimately
// serves coaches more than this page displays (SHADOW_PHI_ROLES); the owner's
// decision constrains the SURFACE, and the constraint is the product.
//
// Reading is fail-closed in presentation: "no record" and "unknown" are
// rendered as action states, never as quiet. The medical gate itself
// (shadowRecommendations/shadowDecisions) already refuses to write against an
// athlete with no clearance record -- this board is where a coach sees that
// coming before the gate says no.
//
// This page replaced a scaffold that rendered org-wide SHADOW observation
// projections under a sports-medicine heading -- data that had nothing to do
// with any athlete's clearance.
//
// PLACING AND LIFTING (capability #82) now happens here too. Until this, the
// hold endpoint had no client caller anywhere in the product that could WRITE:
// a coach could read that a child was held and could not hold a child. Every
// downstream hold behaviour -- the registration STOP, the contact near miss,
// the athlete's own banner -- assumes a hold exists, and nothing in the
// interface could create one. This is the only write surface for holds, and it
// reimplements NO authorization: the route decides whether this coach has
// standing with this child (assertCoachAssignedToAthlete), whether a hold
// already exists, and whether the athlete's sentence was written. The client
// sends the form and renders whatever the server says back.
interface RosterAthlete {
  athlete_id: string;
  full_name?: string;
  dob?: string | null;
}

interface ClearanceRow extends ClearanceReading {
  athlete_id: string;
  full_name: string;
  // The roster row's date of birth, read only to decide whether the family-page link is offered.
  dob?: string | null;
  hold: ActiveHold | null;
  // Whether `hold` was actually read. 'unavailable' = the hold read itself
  // failed, so `hold: null` is NOT "no active hold" -- nobody could look.
  hold_read: HoldRead;
  // HOLDREAD-1: when this row's hold was last read SUCCESSFULLY, and last TRIED (success or failure), epoch ms.
  hold_read_at?: number;
  hold_tried_at?: number;
  // A re-read of a HELD row failed: the hold shown is the last one known, and the row says so.
  hold_stale?: boolean;
  // HOLDREAD-1 follow-up: this row is waiting in a return's read queue and has not been re-checked yet on this return.
  hold_queued?: boolean;
}

type HoldRead = 'loaded' | 'unavailable';

const ADMIN_HOLD_COACH_CANNOT_LIFT =
  'An organization admin placed this hold, so only an organization admin can lift it.';

/**
 * The rungs a coach may PLACE, in the words of the capability's own contract
 * (docs/capabilities/GATES.md §7) -- only the ones the platform actually
 * enforces. `conditioning_only` (GATES.md GAP-6) said out loud that nothing
 * enforces it, and is no longer offered at all: the server refuses it too
 * (training-holds route, OPERATIONAL_TRAINING_HOLD_SCOPES). Historical
 * conditioning_only holds still render everywhere holds are displayed.
 */
const HOLD_SCOPES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'all_training', label: 'All training — the app will not register them for a class or add them to a match or competition until this is lifted' },
  { value: 'contact_only', label: 'No contact — classes stay open; the app will not add them to a match or competition, and a contact reading logged for them is flagged for a person to look at' },
];

const REASON_CATEGORIES: readonly string[] = ['medical', 'fatigue', 'behavioral', 'administrative', 'other'];
/* The stored category in words for the picker (UXB-11). PROPOSED. */
const REASON_CATEGORY_WORDS: Readonly<Record<string, string>> = {
  medical: 'Medical',
  fatigue: 'Fatigue',
  behavioral: 'Behavior',
  administrative: 'Paperwork or admin',
  other: 'Other',
};

const EMPTY_FORM = {
  scope: 'all_training',
  reason_category: 'medical',
  athlete_explanation: '',
  lift_condition_text: '',
  reason_text: '',
};

// Law 7: a refused write is a stamp on the record it was refused for, with the
// server's own reason beside it -- not a toast that scrolls away from the child
// it concerns.
interface Refusal {
  athleteId: string;
  stamp: string;
  message: string;
  // Said by this page about its own form, not by the server: it has nothing
  // to say once that form is gone.
  aboutTheOpenForm?: boolean;
}

/* SETTING CLEARANCE (Jason, card OW25-45 B, 2026-11-19: "Coaches and the
   office" -- both set it, on this board, and the words say so). The control
   moved here from the Decision Loop, which now points to it. The write is the
   same one it always was, POST /api/pilot/shadow/medical-status: the route
   admits coach and organization admin for an athlete in their gym, refuses an
   automatic actor and a 'cleared' carrying restriction flags, and is the only
   writer of the record every contact-clearance gate reads. Nothing about who
   may write is decided here. */
const SET_STATUS_OPTIONS: ReadonlyArray<{ value: ClearanceValue; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'cleared', label: 'Cleared' },
  { value: 'restricted', label: 'Restricted' },
  { value: 'not_cleared', label: 'Not Cleared' },
];
const SET_STATUS_WORDS: Readonly<Record<ClearanceValue, string>> = {
  pending: 'Pending',
  cleared: 'Cleared',
  restricted: 'Restricted',
  not_cleared: 'Not Cleared',
};
const EMPTY_STATUS_DRAFT: { status: ClearanceValue; sourceReference: string } = { status: 'pending', sourceReference: '' };

/* Whether an active hold the read found is the one this form sent: every
   field the coach chose or typed, as the route stores it (trimmed). The staff
   read returns the whole row, so the category and staff note are on it even
   though the board's ActiveHold type does not name them; a row without them
   is not called this form's hold. */
function isTheHoldSent(found: ActiveHold, sent: typeof EMPTY_FORM): boolean {
  const hold = found as ActiveHold & { reason_category?: unknown; reason_text?: unknown };
  return (
    hold.scope === sent.scope
    && hold.reason_category === sent.reason_category
    && hold.athlete_explanation === sent.athlete_explanation.trim()
    && hold.lift_condition_text === sent.lift_condition_text.trim()
    && (hold.reason_text ?? '') === sent.reason_text.trim()
  );
}

/* The route answers a set with `{ ok: true, status: <the new row> }`. Only a
   row for THIS athlete, carrying the status that was sent and a status id, is
   this write's confirmation; anything else is a write the board cannot vouch
   for, and the row is read again rather than painted from the answer. */
function isConfirmedStatus(payload: unknown, athleteId: string, status: ClearanceValue): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const body = payload as { ok?: unknown; status?: unknown };
  if (body.ok !== true || !body.status || typeof body.status !== 'object') return false;
  const row = body.status as { status_id?: unknown; athlete_id?: unknown; status?: unknown };
  return (
    typeof row.status_id === 'string' && row.status_id.trim().length > 0
    && row.athlete_id === athleteId
    && row.status === status
  );
}

export default function SportsMedicinePage() {
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const viewerIsCoach = session?.role === 'coach';
  const [rows, setRows] = useState<ClearanceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // HOLDREAD-1 follow-up: the session ended (a hold read answered 401 or 403). The board stops showing what it can no longer confirm:
  // no hold, no clearance, no last-known anything, and says to sign in again (App Overwatch's ruling, 2026-12-20).
  const [sessionEnded, setSessionEnded] = useState(false);
  // Set at once, inside endSession (not by an effect after the render): an answer that was already in flight must not repaint a hold under the banner.
  const sessionEndedRef = useRef(false);
  // Holds a return found that the board had not shown ("A hold was found for {name}."), announced as an alert. Reset at the start of each pass.
  const [foundHolds, setFoundHolds] = useState<ReadonlyArray<{ athlete_id: string; name: string }>>([]);
  const endSession = useCallback(() => {
    sessionEndedRef.current = true;
    setSessionEnded(true);
    setFoundHolds([]);
    setRows((current) => current.map((row) => ({
      ...row,
      hold: null,
      hold_read: 'unavailable' as const,
      hold_stale: false,
      hold_queued: false,
      clearance: 'unavailable' as const,
      effective_at: null,
      expired_at: null,
      ends_at: null,
    })));
  }, []);
  // "Find an athlete" (app scrub CS-05; the label admin/athletes uses). It
  // narrows what is shown and nothing else: every row is still read, and a row
  // the box hides keeps its own reads and re-reads.
  const [findText, setFindText] = useState('');
  // An athlete handed over by a link (Escalations, lane AS-5 CS-08), in page
  // memory, never the address (#1474 Q2 = C). Taken once: the ref keeps a
  // second effect run from taking it again.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);

  // Write state. One athlete at a time: a hold names one child, and a form
  // shared across rows cannot be submitted against the wrong one.
  // The open place form AND the athlete it is open for, as one value. They
  // used to be two (`openFor`, `form`), and a place for athlete A that came
  // back after the coach had opened B's form ran "close the form, empty the
  // form" against whatever was open: B's half-written hold vanished. A form
  // now belongs to its athlete, and only that athlete's own result closes it.
  // `kept`: this form came back from a failed placement (6A-F3), so it is
  // kept again if another row is opened, even once its row's stamp is gone.
  const [placing, setPlacing] = useState<{ athleteId: string; form: typeof EMPTY_FORM; kept?: boolean } | null>(null);
  const openFor = placing?.athleteId ?? null;
  // The typed forms of failed placements, each under the athlete it was typed
  // for (HOLDFORM-1, 6A-F3). After a failed placement the page tells the coach
  // the sentences are kept; opening another athlete's form, or a re-read that
  // finds a DIFFERENT active hold (refreshHold takes the form down with the
  // row's place control), used to throw them away. A form is only ever read
  // back by its own athlete id, so it never shows under another child
  // (OD-2026-10-01-002 section 5). Page memory only: gone when the page is
  // left, which a sign-out always does.
  const keptDraftsRef = useRef<Map<string, typeof EMPTY_FORM>>(new Map());
  const form = placing?.form ?? EMPTY_FORM;
  const setForm = (update: (current: typeof EMPTY_FORM) => typeof EMPTY_FORM) =>
    setPlacing((current) => (current ? { ...current, form: update(current.form) } : current));
  const [liftNotes, setLiftNotes] = useState<Record<string, string>>({});
  // Per athlete, not one slot for the board: with a single slot, an action
  // finishing on one row re-enabled a button on another row whose own request
  // was still out, and a second click sent a second write or a second read
  // whose stale answer could land last.
  const [busyAthletes, setBusyAthletes] = useState<ReadonlySet<string>>(new Set());
  // HOLDREAD-1: a per-athlete sequence number and the busy set as a ref. The number moves when a write STARTS and
  // when it ENDS (setBusy), when a hold is settled, and when a re-read starts. A re-read's answer is applied only
  // if its athlete's number has not moved and the athlete is not busy at ANSWER time: one that began before a
  // write and answers after it holds a snapshot from before it.
  const holdSeq = useRef(new Map<string, number>());
  const bumpHoldSeq = useCallback((athleteId: string): number => {
    const next = (holdSeq.current.get(athleteId) ?? 0) + 1;
    holdSeq.current.set(athleteId, next);
    return next;
  }, []);
  const busyRef = useRef<ReadonlySet<string>>(new Set());
  const setBusy = useCallback((athleteId: string, busy: boolean) => {
    bumpHoldSeq(athleteId);
    const after = new Set(busyRef.current);
    if (busy) after.add(athleteId);
    else after.delete(athleteId);
    busyRef.current = after;
    setBusyAthletes((current) => {
      const next = new Set(current);
      if (busy) next.add(athleteId);
      else next.delete(athleteId);
      return next;
    });
  }, [bumpHoldSeq]);
  // One refusal per athlete. With a single slot for the board, pressing a
  // button on one row erased the "Hold Not Placed" stamp on another: a child
  // who is NOT held, and whose row no longer said so.
  const [refusals, setRefusals] = useState<ReadonlyMap<string, Refusal>>(new Map());
  const setRefusalFor = useCallback((athleteId: string, refusal: Refusal | null) => {
    setRefusals((current) => {
      const next = new Map(current);
      if (refusal) next.set(athleteId, refusal);
      else next.delete(athleteId);
      return next;
    });
  }, []);

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(CLEARANCE_BOARD_PAGE);
    void (async () => {
      try {
        const rosterRes = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
        });
        if (!rosterRes.ok) throw new Error('Unable to load your roster.');
        const rosterPayload = (await rosterRes.json()) as { items?: unknown } | null;
        // The route always answers with an `items` array. A 200 without one
        // is not "you have no athletes" -- and on this page an empty roster
        // reads as "nothing to check".
        if (!rosterPayload || !Array.isArray(rosterPayload.items)) throw new Error('Unable to load your roster.');
        const roster = rosterPayload.items as RosterAthlete[];

        // One clearance read and one hold read per athlete, through the same
        // routes that enforce the access gate server-side (a coach: the whole
        // gym, issue #1480). A
        // failed read renders as 'unavailable', never as cleared.
        const built = await Promise.all(
          roster.map(async (athlete): Promise<ClearanceRow> => {
            const base: ClearanceRow = {
              athlete_id: athlete.athlete_id,
              full_name: athlete.full_name || 'Unknown',
              dob: athlete.dob,
              clearance: 'unavailable',
              effective_at: null,
              expired_at: null,
              ends_at: null,
              hold: null,
              hold_read: 'unavailable',
              hold_tried_at: Date.now(),
            };
            try {
              const [clearance, holdResult] = await Promise.all([
                readClearance(athlete.athlete_id),
                // A failed hold read never claims a hold it could not read --
                // and never claims "no hold" either. It used to collapse to
                // null, which is the same row a child with no hold gets.
                readActiveHold(athlete.athlete_id).then(
                  (hold) => ({ hold, hold_read: 'loaded' as const }),
                  () => ({ hold: null, hold_read: 'unavailable' as const }),
                ),
              ]);

              // The hold first: a clearance body that will not parse must not
              // take a hold that WAS read off the row.
              base.hold = holdResult.hold;
              base.hold_read = holdResult.hold_read;
              if (holdResult.hold_read === 'loaded') base.hold_read_at = Date.now();
              Object.assign(base, clearance);
            } catch {
              // Leave the fail-closed defaults: clearance unavailable.
            }
            return base;
          }),
        );

        setRows(built);
        setErrorMessage(null);
        // The handed-over athlete is shown only if the roster, the server's
        // answer to whom this viewer may reach, lists them, and by the name
        // the row shows. Not listed, or no name on file: the board opens as it
        // always has.
        const arriving = arrivalAthleteRef.current;
        arrivalAthleteRef.current = null;
        const named = arriving ? roster.find((athlete) => athlete.athlete_id === arriving)?.full_name?.trim() : '';
        if (named) setFindText(named);
      } catch (error) {
        setRows([]);
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the clearance board.');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /* A CLEARANCE CAN RUN OUT WHILE THIS BOARD IS OPEN. Each row is what the
     route said when the board loaded; left alone, a row would go on saying
     "cleared" past its end date while the gate refuses. So a row whose
     clearance is in force and has an end date is read again when that date
     arrives, and the row shows what the route answers -- the board does not
     work out the verdict from the date itself. Only that athlete's row is
     written, and only by the newest read for them.

     A re-read that fails leaves the row 'unavailable' and keeps its end date,
     so the row goes on being asked about until the route answers: a tablet
     that wakes before its network does gets its rows back by itself. */
  const clearanceReadSeq = useRef(new Map<string, number>());
  const clearanceEndings = JSON.stringify(
    rows
      .filter((row) => row.ends_at && (row.clearance === 'cleared' || row.clearance === 'unavailable'))
      .map((row) => [row.athlete_id, row.ends_at]),
  );
  useEffect(() => {
    const cancels = (JSON.parse(clearanceEndings) as Array<[string, string]>).map(([athleteId, endsAt]) =>
      whenPassed(endsAt, () => {
        const seq = (clearanceReadSeq.current.get(athleteId) ?? 0) + 1;
        clearanceReadSeq.current.set(athleteId, seq);
        void readClearance(athleteId).then((reading) => {
          if (clearanceReadSeq.current.get(athleteId) !== seq) return;
          const kept = reading.clearance === 'unavailable' ? { ...reading, ends_at: endsAt } : reading;
          setRows((current) => current.map((row) => (row.athlete_id === athleteId ? { ...row, ...kept } : row)));
        });
      }),
    );
    return () => cancels.forEach((cancel) => cancel());
  }, [clearanceEndings]);

  /**
   * Re-read one athlete's hold after a write.
   *
   * `fallback` is what the board shows if the re-read itself fails, and the two
   * directions are not symmetric. After a PLACE, the write already committed,
   * so falling back to "no hold" would show a held child as free -- the
   * dangerous direction. After a LIFT, the write already committed too, so the
   * hold is gone and showing it as active would be the wrong claim. Each caller
   * passes the outcome the server has already told it is true -- and where the
   * server told it nothing it can show (a PLACE whose response carried no
   * hold, or a PLACE the server refused), the fallback is 'unavailable', never
   * "no hold". A caller with nothing the server confirmed (a lift whose answer
   * was not a confirmation) passes 'keep': a failed re-read then leaves the
   * row exactly as it was. Returns what the row was settled to, or null if it
   * was kept.
   */
  // What a successful read of one athlete's hold does to the board (the part of refreshHold that follows the read,
  // shared with the re-read on return). `readAt` is when the read was made.
  const settleHold = useCallback(
    (athleteId: string, settled: { hold: ActiveHold | null; hold_read: HoldRead }, readAt: number) => {
      // After the session ended nothing is painted on the board: a late answer must not put a hold back under the sign-in banner.
      if (sessionEndedRef.current) return;
      bumpHoldSeq(athleteId);
      // A read that finds this athlete's hold carrying the kept sentences
      // means they saved: they are not offered again once it is lifted.
      const keptDraft = keptDraftsRef.current.get(athleteId);
      if (settled.hold && keptDraft && isTheHoldSent(settled.hold, keptDraft)) keptDraftsRef.current.delete(athleteId);
      // A row that turns out to be held has no place form. Left in `placing`,
      // the form came back by itself, old sentence and all, when the hold was
      // later lifted. HOLDREAD-1: words typed but not yet sent are kept first (the board's rule: nothing the
      // coach wrote is thrown away on a guess), unless they are the hold that was just found.
      if (settled.hold) {
        const hold = settled.hold;
        setPlacing((current) => {
          if (current?.athleteId !== athleteId) return current;
          const typed = current.form;
          const hasWords = typed.athlete_explanation.trim() !== '' || typed.lift_condition_text.trim() !== '' || typed.reason_text.trim() !== '';
          if (hasWords && !isTheHoldSent(hold, typed)) keptDraftsRef.current.set(athleteId, typed);
          return null;
        });
      }
      const marks = settled.hold_read === 'loaded'
        ? { hold_read_at: readAt, hold_tried_at: readAt, hold_stale: false, hold_queued: false }
        : { hold_tried_at: readAt, hold_stale: false, hold_queued: false };
      setRows((current) => current.map((row) => (row.athlete_id === athleteId ? { ...row, ...settled, ...marks } : row)));
    },
    [bumpHoldSeq],
  );

  const refreshHold = useCallback(
    async (
      athleteId: string,
      fallback: { hold: ActiveHold | null; hold_read: HoldRead } | 'keep',
      justPlaced = false,
    ): Promise<{ hold: ActiveHold | null; hold_read: HoldRead } | null> => {
      let next: { hold: ActiveHold | null; hold_read: HoldRead } | null = fallback === 'keep' ? null : fallback;
      try {
        const hold = await readActiveHold(athleteId);
        // The server has just confirmed a placed hold and the read says there
        // is none. One of them is stale, and "no hold" is the dangerous one to
        // believe: the row says unknown until a read agrees.
        next = justPlaced && !hold ? { hold: null, hold_read: 'unavailable' } : { hold, hold_read: 'loaded' };
      } catch (error) {
        // Keep the committed outcome; the board is refreshed on the next load. A refused read (401 or 403) is the session ending.
        if (error instanceof HoldReadRefused) endSession();
      }
      if (!next) return null;
      const settled = next;
      settleHold(athleteId, settled, Date.now());
      return settled;
    },
    [settleHold, endSession],
  );

  // The state the pass reads, through refs, so the pass can be ONE stable callback: useRereadOnReturn runs its
  // read on mount and again whenever the read's identity changes, so a pass that closed over rows or the Find box
  // would start another pass on every keystroke and on its own row updates.
  const rowsRef = useRef<ClearanceRow[]>([]);
  const findRef = useRef('');
  const loadingRef = useRef(true);
  useEffect(() => {
    rowsRef.current = rows;
    findRef.current = findText;
    loadingRef.current = loading;
  }, [rows, findText, loading]);
  /* HOLDREAD-1 (6A-F1): the holds of the athletes on screen, read again when the coach comes back to the board.
     One GET of the per-athlete route each (a coach has no org-wide hold list, by design). The answer is applied
     only if nothing wrote to or refreshed that athlete meanwhile and the athlete is not busy NOW. A failed read
     NEVER makes a row look clear: a row that showed a hold keeps it and says the re-check failed; a row that
     showed no hold becomes "could not be read". Another failure never touches another row. */
  const rereadHold = useCallback(
    async (athleteId: string, signal: AbortSignal) => {
      const mine = bumpHoldSeq(athleteId);
      const triedAt = Date.now();
      let hold: ActiveHold | null = null;
      // An explicit flag, not a nullable value: "failed" must never be read as "no hold" whatever was thrown.
      let failed = false;
      let refused = false;
      try {
        hold = await readActiveHold(athleteId);
      } catch (error) {
        failed = true;
        refused = error instanceof HoldReadRefused;
      }
      // A refused read (401 or 403) is about the SESSION, not this row: it ends the session even if this row's read was replaced,
      // aborted or is busy now.
      if (refused) {
        endSession();
        return;
      }
      if (signal.aborted || sessionEndedRef.current || holdSeq.current.get(athleteId) !== mine || busyRef.current.has(athleteId)) return;
      if (!failed) {
        // A hold the board had not shown for this athlete is announced (a coach should hear it without looking for it).
        const before = rowsRef.current.find((row) => row.athlete_id === athleteId);
        if (hold && before && !before.hold) {
          setFoundHolds((current) => (current.some((found) => found.athlete_id === athleteId) ? current : [...current, { athlete_id: athleteId, name: before.full_name }]));
        }
        settleHold(athleteId, { hold, hold_read: 'loaded' }, triedAt);
        return;
      }
      bumpHoldSeq(athleteId);
      setRows((current) => current.map((row) => {
        if (row.athlete_id !== athleteId) return row;
        return row.hold
          ? { ...row, hold_tried_at: triedAt, hold_stale: true, hold_queued: false }
          : { ...row, hold_tried_at: triedAt, hold_read: 'unavailable' as const, hold_stale: false, hold_queued: false };
      }));
    },
    [bumpHoldSeq, settleHold, endSession],
  );

  // HOLDREAD-1 follow-up: a return that arrives while the board is still loading for the first time is kept as ONE pending return
  // and run when the load ends (the mount run itself is not a return). `passCalls` counts the calls; `passId` lets a pass that was
  // replaced by a newer one leave the newer one's "waiting" marks alone.
  const pendingReturnRef = useRef(false);
  const passCalls = useRef(0);
  const passId = useRef(0);
  const rereadPass = useCallback(
    async (signal: AbortSignal) => {
      passCalls.current += 1;
      if (sessionEndedRef.current) return;
      // Before the first load has finished there is nothing to re-read. A call after the first (a real return) is kept, once.
      if (loadingRef.current || rowsRef.current.length === 0) {
        if (passCalls.current > 1) pendingReturnRef.current = true;
        return;
      }
      pendingReturnRef.current = false;
      const query = findRef.current.trim().toLowerCase();
      // Rows the Find box hides are not re-read; they keep their "as of" time.
      const shown = query ? rowsRef.current.filter((row) => row.full_name.toLowerCase().includes(query)) : rowsRef.current;
      const chosen = chooseRowsToReread(shown, busyRef.current);
      if (chosen.length === 0) return;
      const mine = passId.current + 1;
      passId.current = mine;
      setFoundHolds([]);
      const waiting = new Set(chosen);
      setRows((current) => current.map((row) => (waiting.has(row.athlete_id) ? { ...row, hold_queued: true } : row)));
      const hidden = () => document.visibilityState === 'hidden';
      try {
        for (const batch of inBatches(chosen, HOLD_REREAD_BATCH)) {
          if (signal.aborted || hidden() || sessionEndedRef.current) break;
          await runLimited(
            batch,
            HOLD_REREAD_CONCURRENCY,
            signal,
            (athleteId) => rereadHold(athleteId, signal),
            () => hidden() || sessionEndedRef.current,
          );
        }
      } finally {
        // Rows this pass did not reach (hidden, replaced, signed out) are not "queued" any more: they simply were not re-checked.
        if (passId.current === mine) {
          setRows((current) => (current.some((row) => row.hold_queued) ? current.map((row) => (row.hold_queued ? { ...row, hold_queued: false } : row)) : current));
        }
      }
    },
    [rereadHold],
  );
  const rereadNow = useRereadOnReturn(rereadPass);
  // A return that came while the board was loading runs once the load has ended.
  useEffect(() => {
    if (!loading && pendingReturnRef.current) {
      pendingReturnRef.current = false;
      rereadNow();
    }
  }, [loading, rereadNow]);
  // A Back/Forward restore from the browser's page cache (pageshow with persisted) is a return too: on THIS board only, not in the
  // hook the other screens share.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) rereadNow();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [rereadNow]);
  // For the age marks only: re-renders, reads nothing (App Overwatch: not polling).
  const clockNow = useClockNow();

  // The way back from 'unavailable' without reloading the whole board: one
  // more read of this athlete's hold, through the same refreshHold.
  const recheckHold = async (athleteId: string) => {
    setBusy(athleteId, true);
    try {
      await refreshHold(athleteId, { hold: null, hold_read: 'unavailable' });
    } finally {
      setBusy(athleteId, false);
    }
  };

  // The way back for a row whose hold was shown but whose re-check failed: read it again, and if that fails too
  // the row stays exactly as it was (still the last known hold, still marked), never "no hold".
  const recheckStaleHold = async (athleteId: string) => {
    setBusy(athleteId, true);
    try {
      await refreshHold(athleteId, 'keep');
    } finally {
      setBusy(athleteId, false);
    }
  };

  const postHoldAction = async (body: Record<string, unknown>): Promise<{ ok?: unknown; hold?: unknown } | null> => {
    const response = await fetch(`${apiBase()}/api/pilot/training-holds`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      throw new SaveRefusal(refusalWords({ error: payload.error, status: response.status }));
    }
    return (await response.json().catch(() => null)) as { ok?: unknown; hold?: unknown } | null;
  };

  /* The same for a PLACE: `{ ok: true, hold }` where hold is an ACTIVE hold
     for THIS athlete. Only that row may be painted on this athlete's row
     without a read. A well-formed hold that belongs to someone else, or that
     is not active, is not this placement's confirmation -- and showing it
     here would put another child's hold sentence under this child's name. */
  const isConfirmedPlace = (
    result: { ok?: unknown; hold?: unknown } | null,
    athleteId: string,
  ): result is { ok: true; hold: ActiveHold } => {
    if (!result || result.ok !== true || !isActiveHold(result.hold)) return false;
    const hold = result.hold as ActiveHold & { status?: unknown; athlete_id?: unknown };
    return hold.athlete_id === athleteId && hold.status === 'active';
  };

  /* A 2xx is not a confirmation. The route's answer to a lift is
     `{ ok: true, hold }` where hold is THE hold that was asked about, now
     'lifted'. Only that lets the board say "no hold" without having read it. */
  const isConfirmedLift = (
    result: { ok?: unknown; hold?: unknown } | null,
    athleteId: string,
    holdId: string,
  ): boolean => {
    if (!result || result.ok !== true || !isActiveHold(result.hold)) return false;
    const hold = result.hold as ActiveHold & { status?: unknown; athlete_id?: unknown };
    return hold.hold_id === holdId && hold.status === 'lifted' && hold.athlete_id === athleteId;
  };

  const placeHold = async (athleteId: string) => {
    // The server owns this rule (gate 3: "a hold a child cannot read a reason
    // for is a punishment, not a safety measure"). Checked here only so the
    // coach is told before the round trip, never instead of it.
    if (!form.athlete_explanation.trim()) {
      setRefusalFor(athleteId, {
        athleteId,
        stamp: 'Hold Not Placed',
        message: 'Write the sentence this athlete reads. A hold with no explanation for the child is not placed.',
        aboutTheOpenForm: true,
      });
      return;
    }

    setBusy(athleteId, true);
    setRefusalFor(athleteId, null);
    // What was sent, kept under this athlete if the placement fails: the
    // answer can come back after the coach has opened another athlete's form.
    const sentForm = form;
    try {
      const result = await postHoldAction({
        action: 'place',
        athlete_id: athleteId,
        scope: form.scope,
        reason_category: form.reason_category,
        athlete_explanation: form.athlete_explanation.trim(),
        lift_condition_text: form.lift_condition_text.trim(),
        reason_text: form.reason_text.trim(),
      });
      const confirmed = isConfirmedPlace(result, athleteId);
      const settled = await refreshHold(
        athleteId,
        confirmed ? { hold: result.hold, hold_read: 'loaded' } : { hold: null, hold_read: 'unavailable' },
        true,
      );
      setPlacing((current) => (current?.athleteId === athleteId ? null : current));
      // The sentences are kept for later unless the hold now active is this
      // placement's own: a different hold found by the read does not throw
      // them away.
      if (confirmed || (settled?.hold && isTheHoldSent(settled.hold, sentForm))) keptDraftsRef.current.delete(athleteId);
      else if (settled?.hold) keptDraftsRef.current.set(athleteId, sentForm);
      // A 2xx that was not this placement's confirmation, and no hold found by
      // the read either: the coach pressed "Place hold" and the row shows no
      // hold. Say why, on the row, instead of leaving an unknown row and an
      // emptied form with no explanation.
      if (!confirmed && !settled?.hold) {
        keptDraftsRef.current.set(athleteId, sentForm);
        setRefusalFor(athleteId, {
          athleteId,
          stamp: 'Hold Not Placed',
          message: 'The gym’s server did not confirm this hold. Check again before relying on it; if no hold shows, place it again.',
        });
      }
    } catch (error) {
      if (isConnectionDrop(error)) {
        /* No usable answer: not known either way. Read again BEFORE inviting
           a retry (the server allows one active hold, so repeating a hold
           that landed is refused). The typed sentences stay in the form
           unless the read finds a hold: nothing the coach wrote is thrown
           away on a guess. */
        const typedForm = sentForm;
        const settled = await refreshHold(athleteId, { hold: null, hold_read: 'unavailable' }, false);
        const found = settled?.hold_read === 'loaded' ? settled.hold : null;
        // "It saved" only when the active hold carries everything that was
        // sent, not the athlete's sentence alone (6A-F4): another hold with
        // the same sentence but a different scope, reason or path back is a
        // different hold. Compared as the route stores them (trimmed).
        const ownHold = found !== null && isTheHoldSent(found, typedForm);
        if (ownHold) keptDraftsRef.current.delete(athleteId);
        else keptDraftsRef.current.set(athleteId, typedForm);
        if (ownHold) {
          // It saved. The row now shows the active hold itself; a "Hold Not
          // Placed" stamp beside it would be untrue.
          setRefusalFor(athleteId, null);
        } else {
          setRefusalFor(athleteId, {
            athleteId,
            stamp: 'Hold Not Placed',
            message: found
              ? 'The connection dropped, and the screen checked again: a different hold is already active for this athlete. It is the one shown. Your sentences are kept for when it is lifted.'
              : settled?.hold_read === 'loaded'
                ? 'The connection dropped, and the screen checked again: the hold did not save. Your sentences are kept. Place it again.'
                : 'The connection dropped. It is not known whether the hold was placed, and the screen could not check. Press Check again before you place it again; your sentences are kept.',
          });
        }
        return;
      }
      keptDraftsRef.current.set(athleteId, sentForm);
      setRefusalFor(athleteId, {
        athleteId,
        stamp: 'Hold Not Placed',
        message: error instanceof Error ? error.message : 'The hold was not placed.',
      });
      // A refusal is news about the row: "Hold already exists ... lift it
      // first" means the board's "no hold" is out of date. Read it again
      // rather than leave an open place control beside a hold someone else
      // placed. If this read FAILS, the row is unknown: the server has just
      // contradicted what the board believed and nobody could look again, so
      // the last successful read is not something to keep showing. The
      // refusal's own text stays on the row either way.
      const settled = await refreshHold(athleteId, { hold: null, hold_read: 'unavailable' });
      if (settled && (settled.hold || settled.hold_read === 'unavailable')) {
        setPlacing((current) => (current?.athleteId === athleteId ? null : current));
      }
    } finally {
      setBusy(athleteId, false);
    }
  };

  const liftHold = async (athleteId: string, holdId: string) => {
    setBusy(athleteId, true);
    setRefusalFor(athleteId, null);
    let rereadAfterAnswer = false;
    try {
      const result = await postHoldAction({
        action: 'lift',
        hold_id: holdId,
        lift_note: (liftNotes[athleteId] ?? '').trim(),
      });
      if (isConfirmedLift(result, athleteId, holdId)) {
        // The server allows one active hold per athlete and has just
        // confirmed THIS one lifted, so "no hold" is what it told us even if
        // the re-read fails.
        await refreshHold(athleteId, { hold: null, hold_read: 'loaded' });
        setLiftNotes((current) => ({ ...current, [athleteId]: '' }));
        return;
      }
      // A 2xx that did not confirm the lift. The board does not get to say
      // "no hold" on the strength of it: only a read can, and if the read
      // fails too the hold that was on screen stays on screen.
      const settled = await refreshHold(athleteId, 'keep');
      rereadAfterAnswer = true;
      if (settled && !settled.hold && settled.hold_read === 'loaded') {
        setLiftNotes((current) => ({ ...current, [athleteId]: '' }));
        return;
      }
      throw new SaveRefusal(
        settled?.hold && settled.hold.hold_id !== holdId
          ? 'The gym’s server did not confirm this lift, and a different hold is now active for this athlete. It is the one shown.'
          : 'The gym’s server did not confirm this lift. The hold is still shown; check again before relying on it.',
      );
    } catch (error) {
      if (isConnectionDrop(error)) {
        /* No usable answer: not known either way. Read again, then say what
           the record shows (6A-F2). The server allows one active hold per
           athlete, so a read that finds no hold, or a hold with another id,
           says the hold on screen is no longer active: no "Not Lifted" stamp
           for it, and its lift note goes with it -- a different hold's own
           note box starts empty. A failed read leaves the row, the note and
           the not-known line as they were. */
        const settled = await refreshHold(athleteId, 'keep');
        if (settled && settled.hold_read === 'loaded' && settled.hold?.hold_id !== holdId) {
          setLiftNotes((current) => ({ ...current, [athleteId]: '' }));
          return;
        }
        setRefusalFor(athleteId, {
          athleteId,
          stamp: 'Hold Not Lifted',
          message: settled && settled.hold_read === 'loaded'
            ? 'The connection dropped, and the screen checked again: the hold is still active. Your note is kept; lift it again if you mean to.'
            : connectionDroppedLine('the hold was lifted', 'The hold is still shown until the lift is confirmed; look at the row before lifting it again.', true),
        });
        return;
      }
      setRefusalFor(athleteId, {
        athleteId,
        stamp: 'Hold Not Lifted',
        message: error instanceof Error ? error.message : 'The hold was not lifted.',
      });
      // A refusal is news about the row here too: "hold is 'lifted' and
      // cannot be lifted" means the hold on screen is already gone. Without
      // this read the row kept a lifted hold as active, with no place control
      // and no way forward but a page reload. If the read fails the row
      // stays as it was.
      if (!rereadAfterAnswer) await refreshHold(athleteId, 'keep');
    } finally {
      setBusy(athleteId, false);
    }
  };

  // The open clearance form and the athlete it is for, as one value, for the
  // same reason as `placing`: a form belongs to its athlete, and only that
  // athlete's own result closes it.
  const [settingStatus, setSettingStatus] = useState<{ athleteId: string; draft: typeof EMPTY_STATUS_DRAFT } | null>(null);
  const statusDraft = settingStatus?.draft ?? EMPTY_STATUS_DRAFT;
  const setStatusDraft = (update: (current: typeof EMPTY_STATUS_DRAFT) => typeof EMPTY_STATUS_DRAFT) =>
    setSettingStatus((current) => (current ? { ...current, draft: update(current.draft) } : current));
  // The clearance form's own refusal per athlete, apart from the hold
  // refusals: a hold action on the same row must not wipe a "Status Not Set"
  // reason, and setting clearance must not wipe a "Hold Not Placed" one (Law 7).
  const [statusRefusals, setStatusRefusals] = useState<ReadonlyMap<string, Refusal>>(new Map());
  const setStatusRefusalFor = (athleteId: string, refusal: Refusal | null) =>
    setStatusRefusals((current) => {
      const next = new Map(current);
      if (refusal) next.set(athleteId, refusal);
      else next.delete(athleteId);
      return next;
    });
  // "Status set." under the row it was set on, until that row is touched again.
  const [statusSetFor, setStatusSetFor] = useState<ReadonlySet<string>>(new Set());
  const markStatusSet = (athleteId: string, set: boolean) =>
    setStatusSetFor((current) => {
      const next = new Set(current);
      if (set) next.add(athleteId);
      else next.delete(athleteId);
      return next;
    });

  /* Read one athlete's clearance again after a write and put it on their row.
     The board shows what the route reads back, never what was sent: a status
     the server wrote but this read could not see is 'unavailable', not the
     word in the picker. */
  const rereadClearance = async (athleteId: string) => {
    const seq = (clearanceReadSeq.current.get(athleteId) ?? 0) + 1;
    clearanceReadSeq.current.set(athleteId, seq);
    const reading = await readClearance(athleteId);
    if (clearanceReadSeq.current.get(athleteId) !== seq) return reading;
    setRows((current) => current.map((row) => (row.athlete_id === athleteId ? { ...row, ...reading } : row)));
    return reading;
  };

  // Run by the armed Set Status button only (UXB-03).
  const setClearance = async (athleteId: string) => {
    const sent = statusDraft;
    setBusy(athleteId, true);
    setStatusRefusalFor(athleteId, null);
    markStatusSet(athleteId, false);
    // What the server said, in three kinds: it refused (4xx: nothing was
    // written), it answered (2xx: confirmed or not), or it did not answer
    // clearly (5xx or no response: the write may or may not have landed).
    let outcome: 'refused' | 'answered' | 'unclear' = 'unclear';
    let refusal = '';
    let confirmed = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/medical-status`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athleteId,
          status: sent.status,
          sourceReference: sent.sourceReference.trim() || undefined,
        }),
      });
      if (response.ok) {
        outcome = 'answered';
        confirmed = isConfirmedStatus(await response.json().catch(() => null), athleteId, sent.status);
      } else if (response.status < 500) {
        outcome = 'refused';
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        refusal = refusalWords({ error: payload.error, status: response.status });
      }
    } catch {
      outcome = 'unclear';
    }
    try {
      // Always read the row again: the board shows what is on record now.
      const reading = await rereadClearance(athleteId);
      if (outcome === 'answered') {
        setSettingStatus((current) => (current?.athleteId === athleteId ? null : current));
      }
      if (confirmed && reading.clearance === sent.status) {
        markStatusSet(athleteId, true);
        return;
      }
      const why: Refusal = outcome === 'refused'
        ? { athleteId, stamp: 'Status Not Set', message: refusal || 'The status was not set.' }
        : outcome === 'unclear'
          ? {
            athleteId,
            stamp: 'Status Not Confirmed',
            message: 'The gym’s server did not answer clearly, so this status may or may not have been recorded. The row shows what it reads now; reload the board before relying on it.',
          }
          : !confirmed
            ? {
              athleteId,
              stamp: 'Status Not Confirmed',
              message: 'The gym’s server did not confirm this status. The row shows what it reads now; reload the board before relying on it, and set it again if it is not what you meant.',
            }
            : reading.clearance === 'unavailable'
              ? {
                athleteId,
                stamp: 'Status Not Read Back',
                message: 'The gym’s server recorded this status, but the board could not read it back. Reload the board before relying on it.',
              }
              : {
                athleteId,
                stamp: 'Status Not Read Back',
                message: 'The gym’s server recorded this status, but the row now reads something else -- someone may have set it at the same moment. The row shows what is on record; check it before relying on it.',
              };
      setStatusRefusalFor(athleteId, why);
    } finally {
      setBusy(athleteId, false);
    }
  };

  // A name match, any case, anywhere in the name; an empty box shows everyone.
  const findQuery = findText.trim().toLowerCase();
  const shownRows = findQuery ? rows.filter((row) => row.full_name.toLowerCase().includes(findQuery)) : rows;

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/sports-medicine" allowedRoles={['coach', 'admin']} room="clinic" showShellHeader={false}>
      {/* This div is a CHILD of RoleStandaloneView's room element, so nothing it
          states is outranked by the room: `bg-[var(--hide-950)]` painted a
          full-viewport night-ink rectangle over the clinic's cabinetry AND over
          the plate layer (.room::after sits at z-index:-1), and the flagship
          clinic page rendered as the Night room with a green tint. The shell's
          own comment records the identical correction on its <main>: once a
          room is present the ground utility is not just redundant, it is a
          second answer to "what colour is this page". .room already supplies
          min-height, the ground and --bone-200; the shell's <section> already
          supplies the page padding. */}
      {/* ge-clinic: Golden Era Visual 009 scope. This class is the ONLY change
          on this route -- the instrument board and its dark surround, the
          slate masthead with its riveted brass nameplate, the brushed-steel
          trays the roster stands on, the pinned parchment notes and the
          brass/steel control hierarchy all live in scoped CSS under .ge-clinic
          in design-system/current/ppbf-golden-era.css. Every control,
          clearance badge, hold stamp and refusal on this page is untouched,
          the room's own wall and lamp are left to the committed plate, and the
          --locked safeguarding red is not restated. */}
      <div className="ge-clinic">
        {/* The fixture the room's light has always implied. .room--clinic::before
            throws a green pool from the top of the wall and nothing in the app
            ever hung the lamp casting it. Right-hung deliberately: every
            masthead in this room is left-aligned, so the pool falls on bare
            wall and on the top-right of the panel, never across type.
            Never nearer the edge than 73px: the light hangs 72px past the
            shade, so 8% alone widened the page on a phone (F-023, #1503). */}
        <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />
        <div className="mx-auto max-w-4xl">
          {/* Room DNA (clinic), Feel line: varnished cabinetry. The room's own
              material was unused app-wide -- nine clinic surfaces, 29 panels,
              every one of them the same leather the board, the file room, the
              front office and the night console are made of, which is why this
              room read generic even standing against the right wall.

              The masthead is set in the blackletter the design system reserves
              for exactly one thing ("the clinic masthead only") and only at
              display size; the README is explicit that it fails Law 3 small, so
              it is nowhere near body copy.

              .mat-wood's lit top edge is --wood-500 (#7A5029), where
              .t-eyebrow's --brass-400 measures 3.34:1 -- under the 4.5:1 an
              11px label owes. --brass-200 clears it at 5.39:1. That restatement
              belongs in ppbf.css beside the .mat-paper and .on-canvas ones it
              mirrors (`.mat-wood .t-eyebrow`); it is stated here because this
              branch does not own that sheet. Raised, not taken. */}
          <div className="mat-wood mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]">
            <p className="t-eyebrow text-[color:var(--brass-200)]">Sports Medicine</p>
            <h1
              className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]"
              style={{ fontSize: 'var(--t-2xl)' }}
            >
              Clearance Board
            </h1>
            <ClusterNav cluster="clinic" />
            <p className="mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
              Clearance status and active training holds for your roster — exactly what the athlete themselves
              can read, and nothing more. Clearance records are set here, by coaches and the office. An athlete with no record
              shows as having none; nothing is held back from them because of it.
            </p>
            <p className="mt-[var(--s3)] text-[length:var(--t-sm)] leading-relaxed text-[color:var(--bone-300)]">
              You can place a Training Hold here for any athlete in your gym. Placing a hold notifies
              an organization admin in the same breath, and the sentence you write is the one that athlete and
              their guardian read.
            </p>
          </div>

          {/* The board's links, above the roster rather than under it (app
              scrub CS-05): on a long roster the foot of the page is far. */}
          <div className="mb-[var(--s5)] flex flex-wrap gap-[var(--s3)]">
            {/* Injury Record and Medical Restrictions are sections of Athlete
                Safety now (S2-3 A); each link opens its own section. */}
            <Link href={`${ATHLETE_SAFETY_PAGE}#injury-record`} className="btn btn--ghost">
              Injury Record
            </Link>
            <Link href="/coach/sparring-exposure#sparring-caps" className="btn btn--ghost">
              Sparring and Limits
            </Link>
            {/* USA Boxing medical restrictions (Backbone P22) are not on this
                board: its 2026-08-15 rule is clearance and holds only, never
                clinical detail (OD-2026-10-04-001, -017). A link only, to
                their section of Athlete Safety. */}
            <Link href={`${ATHLETE_SAFETY_PAGE}#medical-restrictions`} className="btn btn--ghost">
              Medical Restrictions
            </Link>
            {/* USA Boxing membership and physicals (Backbone P12) by the same
                rule: their own page, a link only, never on this board. */}
            <Link href="/coach/usa-boxing" className="btn btn--ghost">
              USA Boxing and Physicals
            </Link>
            <Link href="/coach/progression-intelligence" className="btn btn--ghost">
              Progression Intelligence
            </Link>
            <Link href="/coach/performance-analytics" className="btn btn--ghost">
              Who to See First
            </Link>
          </div>

          {/* A board that would not load is a network fact, not a medical one.
              It wore .alert--critical -- the same --locked red as "a clinician
              said no" -- alongside eight other "unable to load" banners across
              this room. --restricted carries it now, glyph and uppercase label
              intact (Law 3), and --locked is left to mean a child is in
              danger. (Red itself is not reserved, OD-2026-09-29-001.) */}
          {errorMessage && (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          {sessionEnded ? (
            <div className="alert alert--warning" role="alert" data-session-ended>
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-msg">
                  Your session has ended. Sign in again to see holds.{' '}
                  <Link href="/login" className="btn btn--ghost">Sign in</Link>
                </p>
              </div>
            </div>
          ) : null}

          {/* A hold a return found that the board had not shown. An alert, not a status: it is a safety fact a coach should hear. */}
          {foundHolds.length > 0 ? (
            <div data-new-hold-alert>
              {foundHolds.map((found) => (
                <div key={found.athlete_id} className="alert alert--warning" role="alert" data-new-hold-alert-for={found.athlete_id}>
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-msg">{`A hold was found for ${found.name}.`}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {loading ? (
            <div className="flex justify-center py-[var(--s7)]">
              <span className="working">Loading clearance board...</span>
            </div>
          ) : errorMessage ? (
            /* THE BOARD COULD NOT BE READ, WHICH IS NOT THE SAME AS AN EMPTY
               BOARD. This screen answers "who is medically cleared", so an
               empty roster here reads as "nothing to check" -- which on this
               one screen means "everyone may train". The per-row failure was
               already fail-closed (clearanceBadge's 'unavailable'); only the
               whole-board failure escaped, and it escaped into the most
               reassuring sentence on the page. */
            <div className="mat-leather rounded-[var(--r-lg)] border-2 border-[var(--restricted)]">
              <div className="empty">
                <div className="empty-title text-[var(--restricted-ink)]">
                  The clearance board could not be read
                </div>
                <p className="empty-msg mx-auto">
                  This is not a statement that you have no athletes, and not a statement that
                  anyone is cleared. Nobody could look. Reload, and if it persists, say so before
                  making a clearance decision from this screen.
                </p>
              </div>
            </div>
          ) : rows.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">No athletes on your roster</div>
                <p className="empty-msg mx-auto">Every athlete in your gym will appear here with their clearance state.</p>
              </div>
            </div>
          ) : (
            <>
            <div className="field mb-[var(--s4)]">
              <label className="t-label" htmlFor="clearance-find">Find an athlete</label>
              {/* input--kiosk: `.input` alone is floored at 46px unlayered,
                  under the kiosk 55px (as the drill and template Find boxes). */}
              <input
                id="clearance-find"
                type="search"
                className="input input--kiosk"
                value={findText}
                onChange={(event) => setFindText(event.target.value)}
                autoComplete="off"
              />
              {/* The count, always on screen, in Workout Templates' words for its
                  Find box: a narrowed board says how much it is hiding. */}
              <p aria-live="polite" className="t-label text-[color:var(--bone-400)]">
                {findQuery
                  ? `${shownRows.length} of ${rows.length} ${rows.length === 1 ? 'athlete matches' : 'athletes match'}.`
                  : `${rows.length} ${rows.length === 1 ? 'athlete' : 'athletes'}.`}
              </p>
            </div>
            {shownRows.length === 0 ? (
              <p className="t-body">
                {`No athlete matches "${findText.trim()}". Clear the box to see them all.`}
              </p>
            ) : null}
            <ul className="space-y-[var(--s3)]">
              {shownRows.map((row) => {
                const badge = clearanceBadge(row);
                const busy = busyAthletes.has(row.athlete_id);
                const rowRefusal = refusals.get(row.athlete_id) ?? null;
                return (
                  <li key={row.athlete_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                    <div className="flex flex-wrap items-center gap-[var(--s3)]">
                      <span className="t-body font-semibold text-[color:var(--bone-100)]">{row.full_name}</span>
                      <span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{badge.label}</span>
                      {row.effective_at ? (
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                          since {formatGymDateNumeric(row.effective_at)}
                        </span>
                      ) : null}
                      {row.expired_at && formatGymDateNumeric(row.expired_at) ? (
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                          expired {formatGymDateNumeric(row.expired_at)}
                        </span>
                      ) : null}
                    </div>
                    {row.clearance === null ? (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
                        No clearance record on file. A coach or the office sets one below.
                      </p>
                    ) : null}
                    {row.clearance === 'cleared_expired' ? (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
                        This clearance passed its end date, so it no longer counts.
                      </p>
                    ) : null}
                    {row.clearance === 'unavailable' ? (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
                        Clearance could not be read just now. Unknown is not cleared — check again before
                        making a call that depends on it.
                      </p>
                    ) : null}
                    {/* SET CLEARANCE (OW25-45 B): one form at a time, opened from
                        its own row, like the hold form below. What this board
                        shows stays what it always showed: the status and its
                        dates. A source reference typed here is saved with the
                        record for staff and never displayed on this board
                        (the 2026-08-15 surface rule; Overwatch, SH Q3). */}
                    {settingStatus?.athleteId === row.athlete_id ? (
                      <div className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
                        <p className="t-eyebrow">Set clearance status</p>
                        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>
                          Setting a new status never clears an existing restriction automatically — each change
                          is its own record, attributed to you.
                        </p>
                        <div className="mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2">
                          <div className="field">
                            <label className="t-label" htmlFor={`status-new-${row.athlete_id}`}>New status</label>
                            <select
                              id={`status-new-${row.athlete_id}`}
                              className="select"
                              value={statusDraft.status}
                              onChange={(event) => setStatusDraft((d) => ({ ...d, status: event.target.value as ClearanceValue }))}
                            >
                              {SET_STATUS_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label className="t-label" htmlFor={`status-ref-${row.athlete_id}`}>
                              Source reference (optional)
                            </label>
                            <input
                              id={`status-ref-${row.athlete_id}`}
                              className="input"
                              aria-describedby={`status-ref-hint-${row.athlete_id}`}
                              placeholder="e.g. physician note, incident id"
                              maxLength={500}
                              value={statusDraft.sourceReference}
                              onChange={(event) => setStatusDraft((d) => ({ ...d, sourceReference: event.target.value }))}
                            />
                            <p
                              id={`status-ref-hint-${row.athlete_id}`}
                              className="t-body mt-[var(--s2)]"
                              style={{ fontSize: 'var(--t-xs)' }}
                            >
                              Saved with the record for staff. This board does not show it.
                            </p>
                          </div>
                        </div>
                        <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                          {/* A plain button, like "Place hold", the board's other
                              medical write: inside .ge-clinic every .btn wears
                              the clinic's brass, and the medical-stop red stays
                              the not-cleared badge's alone. The armed second
                              press (UXB-03) is what guards this write. */}
                          <ArmedButton
                            className="btn"
                            armKey={`${row.athlete_id}:${statusDraft.status}`}
                            busy={busy}
                            busyLabel="Setting…"
                            armedLabel={`Press again: set ${row.full_name} to ${SET_STATUS_WORDS[statusDraft.status]}`}
                            onConfirm={() => void setClearance(row.athlete_id)}
                          >
                            Set Status
                          </ArmedButton>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            disabled={busy}
                            onClick={() => setSettingStatus(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy}
                          onClick={() => {
                            setSettingStatus({ athleteId: row.athlete_id, draft: { ...EMPTY_STATUS_DRAFT } });
                            markStatusSet(row.athlete_id, false);
                            setStatusRefusalFor(row.athlete_id, null);
                          }}
                        >
                          Set clearance status
                        </button>
                        {/* Opens the Decision Loop on this athlete, at the post
                            (app scrub CS-03). Named for the heading it lands on,
                            one name per thing (lane AS-5 Q7a = A). The athlete
                            goes in page memory, never the address. */}
                        {/* Not offered for an adult: the guardian link goes dormant at 18
                            (OD-2026-10-07-008). An unknown age counts as a minor (OD-2026-10-04-010). */}
                        {isMinor(row.dob, new Date()) && (
                          <Link
                            href={`${DECISION_LOOP_PAGE}#${POST_TO_FAMILY_SECTION}`}
                            className="btn btn--ghost"
                            onClick={(event) => {
                              if (isPlainClick(event)) handOffArrivalAthlete(row.athlete_id, DECISION_LOOP_PAGE);
                            }}
                          >
                            Post to the Family&apos;s Page
                          </Link>
                        )}
                        {/* This athlete's injuries, restrictions and family notes
                            (S2-3 A), opened on them; the athlete goes in page
                            memory, never the address. */}
                        <Link
                          href={ATHLETE_SAFETY_PAGE}
                          className="btn btn--ghost"
                          onClick={(event) => {
                            if (isPlainClick(event)) handOffArrivalAthlete(row.athlete_id, ATHLETE_SAFETY_PAGE);
                          }}
                        >
                          Athlete Safety
                        </Link>
                        {statusSetFor.has(row.athlete_id) ? (
                          <p role="status" className="t-body" style={{ fontSize: 'var(--t-sm)' }}>Status set.</p>
                        ) : null}
                      </div>
                    )}
                    {/* The failure of a re-check is announced (role="status"). The row's AGE is not: it changes on the display clock's
                        tick, and the tick stays out of every live region. */}
                    {row.hold_stale ? (
                      <p
                        role="status"
                        data-hold-age={row.athlete_id}
                        className="t-label mt-[var(--s2)] text-[color:var(--bone-300)]"
                      >
                        {`Last checked ${(row.hold_read_at ? formatGymTimeOfDay(row.hold_read_at) : null) ?? 'earlier'}; the re-check failed, so this hold may have changed. `}
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy}
                          aria-busy={busy}
                          onClick={() => void recheckStaleHold(row.athlete_id)}
                        >
                          {busy ? 'Checking…' : 'Check again'}
                        </button>
                      </p>
                    ) : row.hold_queued ? (
                      <p data-hold-queued={row.athlete_id} className="t-label mt-[var(--s2)] text-[color:var(--bone-300)]">
                        Not rechecked yet.
                      </p>
                    ) : row.hold_read === 'loaded' && holdIsOldEnoughToMark(row.hold_read_at, clockNow) ? (
                      <p data-hold-age={row.athlete_id} className="t-label mt-[var(--s2)] text-[color:var(--bone-300)]">
                        {`${row.hold ? 'Hold' : 'No hold'}, last verified ${formatGymTimeOfDay(row.hold_read_at ?? clockNow) ?? 'earlier'}.`}
                      </p>
                    ) : null}
                    {row.hold ? (
                      <div data-refusal-stamp="training_hold" className="mt-[var(--s3)]">
                        {/* Same brass, non-punitive mark as the floor room's
                            TrainingHoldBanner and the guardian's safety page
                            (Room DNA: the clinic room's cooler chrome does not
                            change the stamp itself). Still the bare glyph/label
                            here, not the family surfaces' full RefusalStamp:
                            this staff roster is one row per athlete over
                            listTrainingHolds' raw TrainingHoldRow, not the
                            athlete-safe projection those two now resolve a
                            placed_by_name through (2026-08-19 decision) --
                            staff already knows who's placing/lifting a hold
                            from the roster itself, so adding a per-row name
                            lookup here is a separate, un-asked-for slice, not
                            a gap this owner decision covers. */}
                        <span className="stamp stamp--brass stamp--flat stamp--kiosk">
                          <i aria-hidden="true">{TRAINING_HOLD_GLYPH}</i>
                          <span>{TRAINING_HOLD_LABEL}</span>
                        </span>
                        <div className="mat-paper mt-[var(--s2)] rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-700)] p-[var(--s3)]">
                          <p className="t-eyebrow">Active Training Hold — {row.hold.scope.replaceAll('_', ' ')}</p>
                          <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>{row.hold.athlete_explanation}</p>
                          {/* NEVER CONDITIONAL. This line used to render only
                              when a lift condition had been written, and the
                              field that fills it is optional -- so a hold could
                              show a stamp, a scope, an explanation and a Lift
                              button, and say nothing at all about what ends it.
                              The rest of the app refuses that: RefusalStamp's
                              training_hold THROWS rather than render a blank
                              hold, because "a hold that reads as blank tells an
                              athlete 'something is wrong and nobody will say
                              what', which is the opposite of the non-punitive,
                              path-back intent"; TrainingHoldBanner, the surface
                              the athlete actually reads, substitutes
                              `Ask ${placed_by_name} what has to happen next.`

                              Throwing is not the right shape HERE. This is the
                              staff board, and a thrown render would take the
                              held child off the coach's screen entirely -- the
                              dangerous direction. So it states the gap instead,
                              in the same words the child is being given, which
                              is the only honest thing this projection can say:
                              listTrainingHolds returns the raw staff row, which
                              carries placed_by_account_id and no resolved name
                              (see the note on the stamp above), so naming a
                              coach here would mean inventing one. */}
                          <p className="t-label mt-[var(--s2)]">
                            Lifts when:{' '}
                            {row.hold.lift_condition_text
                              || 'Not written down — all this athlete is told is to ask whoever placed the hold. Tell them what ends it.'}
                          </p>
                          {row.hold.hold_id && viewerIsCoach
                            && typeof row.hold.placed_by_role === 'string' && row.hold.placed_by_role !== 'coach' ? (
                            <p className="t-body mt-[var(--s3)]">{ADMIN_HOLD_COACH_CANNOT_LIFT}</p>
                          ) : row.hold.hold_id ? (
                            <div className="mt-[var(--s3)] flex flex-wrap items-end gap-[var(--s3)]">
                              <div className="field grow">
                                <label className="t-label" htmlFor={`lift-note-${row.athlete_id}`}>
                                  Lift note (optional)
                                </label>
                                <input
                                  id={`lift-note-${row.athlete_id}`}
                                  className="input"
                                  value={liftNotes[row.athlete_id] ?? ''}
                                  onChange={(event) =>
                                    setLiftNotes((current) => ({ ...current, [row.athlete_id]: event.target.value }))
                                  }
                                />
                              </div>
                              {/* One press used to lift it; the first press now arms (UXB-03). */}
                              <ArmedButton
                                className="btn btn--ghost"
                                armKey={row.hold.hold_id}
                                busy={busy}
                                busyLabel="Lifting…"
                                armedLabel={`Press again: lift ${row.full_name}’s hold`}
                                onConfirm={() => void liftHold(row.athlete_id, row.hold?.hold_id ?? '')}
                              >
                                Lift this hold
                              </ArmedButton>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : openFor === row.athlete_id && row.hold_read !== 'unavailable' ? (
                      <div className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
                        <p className="t-eyebrow">Place a training hold</p>
                        <div className="mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2">
                          <div className="field">
                            <label className="t-label" htmlFor={`hold-scope-${row.athlete_id}`}>What stops</label>
                            <select
                              id={`hold-scope-${row.athlete_id}`}
                              className="select"
                              value={form.scope}
                              onChange={(event) => setForm((f) => ({ ...f, scope: event.target.value }))}
                            >
                              {HOLD_SCOPES.map((scope) => (
                                <option key={scope.value} value={scope.value}>{scope.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label className="t-label" htmlFor={`hold-category-${row.athlete_id}`}>Why (category)</label>
                            <select
                              id={`hold-category-${row.athlete_id}`}
                              className="select"
                              value={form.reason_category}
                              onChange={(event) => setForm((f) => ({ ...f, reason_category: event.target.value }))}
                            >
                              {REASON_CATEGORIES.map((category) => (
                                <option key={category} value={category}>{REASON_CATEGORY_WORDS[category] ?? category}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div className="field mt-[var(--s3)]">
                          <label className="t-label" htmlFor={`hold-explanation-${row.athlete_id}`}>
                            What this athlete reads (required)
                          </label>
                          <textarea
                            id={`hold-explanation-${row.athlete_id}`}
                            className="textarea"
                            rows={2}
                            value={form.athlete_explanation}
                            onChange={(event) => setForm((f) => ({ ...f, athlete_explanation: event.target.value }))}
                          />
                        </div>
                        <div className="field mt-[var(--s3)]">
                          <label className="t-label" htmlFor={`hold-lift-${row.athlete_id}`}>
                            What lifts it — the path back (they read this too)
                          </label>
                          <input
                            id={`hold-lift-${row.athlete_id}`}
                            className="input"
                            aria-describedby={`hold-lift-hint-${row.athlete_id}`}
                            value={form.lift_condition_text}
                            onChange={(event) => setForm((f) => ({ ...f, lift_condition_text: event.target.value }))}
                          />
                          {/* Not made required, deliberately. The route does not
                              require it (only the athlete's sentence is gated
                              server-side), and TrainingHoldBanner's own comment
                              settles why the app answers a missing condition
                              with an honest fallback rather than a locked form:
                              a safety hold that does not get placed because a
                              coach cannot yet phrase the lift condition is
                              worse than a hold whose path back is "ask me".
                              What changes is that leaving it blank is now an
                              informed choice instead of the word "optional". */}
                          <p
                            id={`hold-lift-hint-${row.athlete_id}`}
                            className="t-body mt-[var(--s2)]"
                            style={{ fontSize: 'var(--t-xs)' }}
                          >
                            Leave this blank only if you genuinely cannot say yet — then all they are told is
                            to come and ask you.
                          </p>
                        </div>
                        <div className="field mt-[var(--s3)]">
                          <label className="t-label" htmlFor={`hold-reason-${row.athlete_id}`}>
                            Staff note (optional — the athlete and their guardian never see this)
                          </label>
                          <input
                            id={`hold-reason-${row.athlete_id}`}
                            className="input"
                            value={form.reason_text}
                            onChange={(event) => setForm((f) => ({ ...f, reason_text: event.target.value }))}
                          />
                        </div>
                        <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            aria-busy={busy}
                            onClick={() => void placeHold(row.athlete_id)}
                          >
                            {busy ? 'Placing…' : 'Place hold'}
                          </button>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            disabled={busy}
                            onClick={() => { keptDraftsRef.current.delete(row.athlete_id); setPlacing(null); setRefusalFor(row.athlete_id, null); }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      /* ONE place control, in two states. When the hold was
                         read and there is none, it opens the form. When
                         NOBODY COULD LOOK (hold_read 'unavailable') it is not
                         the hold stamp -- this board never claims a hold it
                         could not read -- and not the live control either,
                         which is the row a child with no hold gets. Owner
                         decision 2026-10-01 (Jason, "3 B"): the place control
                         is DISABLED until a read succeeds -- shown, with its
                         reason beside it, not hidden. "Check again" is the
                         read that can succeed. */
                      <div
                        data-hold-read={row.hold_read === 'unavailable' ? 'unavailable' : undefined}
                        className="mt-[var(--s3)]"
                      >
                        {row.hold_read === 'unavailable' ? (
                          <p
                            id={`hold-unread-${row.athlete_id}`}
                            role="status"
                            className="t-body mb-[var(--s3)] text-[color:var(--bone-300)]"
                            style={{ fontSize: 'var(--t-sm)' }}
                          >
                            Training hold could not be read just now. Unknown is not “no hold” — check again
                            before making a call that depends on it. A hold cannot be placed from this row
                            until it has been read.
                          </p>
                        ) : null}
                        <div className="flex flex-wrap gap-[var(--s3)]">
                          <button
                            type="button"
                            className="btn btn--ghost"
                            disabled={row.hold_read === 'unavailable' || busy}
                            aria-describedby={row.hold_read === 'unavailable' ? `hold-unread-${row.athlete_id}` : undefined}
                            onClick={() => {
                              // Opening the form of this row discards whichever
                              // form was open. A prompt about THAT form (write
                              // the sentence) goes with it; what the server
                              // said about another row stays on that row. (No
                              // quote marks in here: the clinic control guard
                              // reads this tag with a quote-aware scanner.)
                              const discarded = placing?.athleteId;
                              if (discarded && refusals.get(discarded)?.aboutTheOpenForm) setRefusalFor(discarded, null);
                              // A form left after a failed placement is kept
                              // under its own athlete (6A-F3); an ordinary
                              // half-typed one is discarded, as before.
                              const outgoing = placing;
                              const outgoingRefusal = outgoing ? refusals.get(outgoing.athleteId) : undefined;
                              if (outgoing && outgoing.athleteId !== row.athlete_id && (outgoing.kept || (outgoingRefusal?.stamp === 'Hold Not Placed' && !outgoingRefusal.aboutTheOpenForm))) {
                                keptDraftsRef.current.set(outgoing.athleteId, outgoing.form);
                              }
                              const kept = keptDraftsRef.current.get(row.athlete_id) ?? null;
                              keptDraftsRef.current.delete(row.athlete_id);
                              setPlacing({ athleteId: row.athlete_id, form: { ...(kept ?? EMPTY_FORM) }, kept: kept !== null });
                              setRefusalFor(row.athlete_id, null);
                            }}
                          >
                            Place a training hold
                          </button>
                          {row.hold_read === 'unavailable' ? (
                            <button
                              type="button"
                              className="btn btn--ghost"
                              disabled={busy}
                              aria-busy={busy}
                              onClick={() => void recheckHold(row.athlete_id)}
                            >
                              {busy ? 'Checking…' : 'Check again'}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )}
                    {/* Lifted and expired holds, read on demand (F-071). Athlete-safe
                        fields only, under this board's 2026-08-15 rule. */}
                    <PastTrainingHolds
                      athleteId={row.athlete_id}
                      athleteName={row.full_name}
                      reloadKey={row.hold?.hold_id ?? 'none'}
                    />
                    {statusRefusals.get(row.athlete_id) ? (
                      <div className="mt-[var(--s3)]" role="alert">
                        {/* Brass and ▲, as the hold refusals below: a write the
                            server bounced is CANNOT_BE_DONE, never the red. */}
                        <span className="stamp stamp--brass stamp--flat">
                          <i aria-hidden="true">▲</i> {statusRefusals.get(row.athlete_id)?.stamp}
                        </span>
                        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>
                          {statusRefusals.get(row.athlete_id)?.message}
                        </p>
                      </div>
                    ) : null}
                    {rowRefusal ? (
                      <div className="mt-[var(--s3)]" role="alert">
                        {/* Brass, not red. The bare .stamp renders in
                            --stamp-red (#A81E22, the same ink as --locked), and
                            what it was carrying is a client-side required-field
                            message and raw HTTP status text. RefusalStamp's
                            locked art policy is explicit that
                            MEDICALLY_NOT_ALLOWED is the ONLY kind that may wear
                            red -- "a coach who is not scoped to an athlete and
                            a same-day medical hold must never wear the same
                            colour of no". A write the server bounced is
                            CANNOT_BE_DONE, so it takes that family's brass and
                            its ▲, which also gives the mark the glyph Law 3
                            asks for and it never had. */}
                        <span className="stamp stamp--brass stamp--flat">
                          <i aria-hidden="true">▲</i> {rowRefusal.stamp}
                        </span>
                        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>{rowRefusal.message}</p>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            </>
          )}


        {/* The four words, at the foot of the page — the same foot the
            approved boards put under every full screen. See WorkAxis. */}
        <WorkAxis />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
