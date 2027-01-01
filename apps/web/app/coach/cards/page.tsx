'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import AppNotesList, { type NotesAnswer, readNotesAnswer } from '@/components/AppNotesList';
import StepNotes from '@/components/IssuedWorkoutStepNotes';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import CoachInstructionPanel from '@/components/drills/CoachInstructionPanel';
import { readAssignmentInstruction, readReferenceInstruction } from '@/components/drills/drillInstructionRead';
import { useDrillOpener } from '@/components/drills/useDrillOpener';
import type { CoachRosterAthlete } from '@/src/server/pilot/contracts';
import type { DrillLibraryResponse, PilotDrill } from '@/src/server/pilot/drills';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymStamp } from '@/src/lib/gymTime';
import { readIssuedWorkouts, type IssuedWorkoutView } from '@/src/lib/issuedWorkouts';
import ClusterNav from '@/components/ClusterNav';
import { COACH_CARDS_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { useRoomLook } from '@/components/look/roomLook';

import s from './CardBox.module.css';

// Coach Cards -- issue work straight onto the assignment spine, to one
// athlete or to a whole program. No gap, no detection, no new engine: a
// card is a drill assignment the athlete already knows how to log against,
// and verification reuses the completions verify endpoint verbatim.

// The roster row as the server actually sends it. Typed from the producer
// (getAthletesForCoach -> CoachRosterAthlete) rather than redeclared: this
// picker first shipped reading `display_name`, a key
// /api/pilot/athletes/list has never sent, so every option fell through to
// the raw athlete_id in production while the test mock -- which invented
// the same key -- stayed green.
type RosterAthlete = Pick<CoachRosterAthlete, 'athlete_id' | 'full_name'>;

// Exactly the four fields the coach branch of GET /api/pilot/admin/programs
// returns (notes is stripped for a coach).
interface ProgramOption {
  program_id: string;
  program_name: string;
  status: string;
  active_member_count: number;
}

interface CardCompletion {
  completion_id: string;
  completed_at: string;
  reps_completed: number | null;
  notes: string;
  verification_status: string;
  verified_at: string | null;
}

interface CoachCard {
  assignment_id: string;
  athlete_id: string;
  athlete_name: string;
  issuance_id: string | null;
  // The operational drill the card was issued against; null only on a legacy
  // row. Every card in one issuance shares it (issueCoachCardToProgram binds
  // one drill for the whole program), so the group reads it off its first card.
  drill_id: string | null;
  drill_name: string;
  drill_description: string;
  drill_display_name: string;
  drill_display_description: string;
  drill_difficulty: string;
  rep_count: number | null;
  duration_minutes: number | null;
  frequency_per_week: number | null;
  due_date: string | null;
  status: string;
  completion_percentage: number;
  assigned_at: string;
  completions: CardCompletion[];
}

interface IssuanceGroup {
  issuance_id: string | null;
  assigned_at: string;
  cards: CoachCard[];
  // Set by arrangeGroups when the cards are the steps of one issued workout
  // template: they are then in the coach's order.
  workout?: IssuedWorkoutView;
}

/**
 * The groups in the order they are drawn. The server's groups keep their order
 * (newest first). A step of an issued workout arrives as a card standing alone
 * (the issue writes one individual card per step), so the alone-standing cards
 * that are steps of one workout are gathered into ONE group, in the coach's
 * order, standing where the first of them stood. Every other group -- a
 * program issuance, an individual card in no workout -- is passed through
 * untouched. An assignment two workouts both name is a step of the first
 * only, an issue id the answer repeats is one workout, and only cards the
 * server sent are drawn, so nothing is drawn twice or invented.
 */
function arrangeGroups(groups: IssuanceGroup[], workouts: IssuedWorkoutView[]): IssuanceGroup[] {
  const workoutOf = new Map<string, IssuedWorkoutView>();
  const ordinalOf = new Map<string, number>();
  const issueIds = new Set<string>();
  for (const workout of workouts) {
    if (issueIds.has(workout.issue_id)) continue;
    issueIds.add(workout.issue_id);
    for (const step of workout.steps) {
      if (workoutOf.has(step.assignment_id)) continue;
      workoutOf.set(step.assignment_id, workout);
      ordinalOf.set(step.assignment_id, step.ordinal);
    }
  }
  /** The workout a group is one step of: only a card standing alone can be one. */
  const stepWorkout = (group: IssuanceGroup) =>
    group.issuance_id === null && group.cards.length === 1 ? workoutOf.get(group.cards[0].assignment_id) : undefined;

  const cardsOf = new Map<IssuedWorkoutView, CoachCard[]>();
  for (const group of groups) {
    const workout = stepWorkout(group);
    if (workout) cardsOf.set(workout, [...(cardsOf.get(workout) ?? []), group.cards[0]]);
  }

  const arranged: IssuanceGroup[] = [];
  for (const group of groups) {
    const workout = stepWorkout(group);
    if (!workout) {
      arranged.push(group);
      continue;
    }
    const cards = cardsOf.get(workout);
    // Drawn where the first of its cards stood; the rest were gathered there.
    if (!cards) continue;
    cardsOf.delete(workout);
    cards.sort((a, b) => (ordinalOf.get(a.assignment_id) ?? 0) - (ordinalOf.get(b.assignment_id) ?? 0));
    arranged.push({ issuance_id: null, assigned_at: group.assigned_at, cards, workout });
  }
  return arranged;
}

interface IssuanceReport {
  program_id: string;
  program_name: string;
  issuance_id: string;
  issued: { athlete_id: string; athlete_name: string; assignment_id: string }[];
  skipped: { athlete_id: string; athlete_name: string }[];
  /** Lane P22b (Q3): members not issued a sparring-level card because a USA Boxing medical restriction is on file. */
  skipped_medical_restriction?: { athlete_id: string; athlete_name: string }[];
}

// No title or description: since W-D3 (OD-2026-09-18-001) a card takes its
// wording from the drill it points at, so there is nothing for the coach to
// type. The drill IS the identity.
const EMPTY_FORM = {
  athlete_id: '',
  program_id: '',
  drill_id: '',
  drill_difficulty: 'intermediate',
  rep_count: '',
  duration_minutes: '',
  frequency_per_week: '',
  due_date: '',
};

export default function CoachCardsPage() {
  // The new look (CardBox.module.css) is the same page in other clothes: a clipboard and a wooden box of cards.
  const newLook = useRoomLook('coachCards') === 'new';
  const sheet = (own: string, old: string) => (newLook ? { className: own, 'data-paper': true } : { className: old });
  const [mode, setMode] = useState<'athlete' | 'program'>('athlete');
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [roster, setRoster] = useState<RosterAthlete[]>([]);
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  const [drills, setDrills] = useState<PilotDrill[]>([]);
  const [groups, setGroups] = useState<IssuanceGroup[]>([]);
  const [report, setReport] = useState<IssuanceReport | null>(null);
  // P14 notes on a sparring-level card (lane BB2-FU, FU-7; plan PR #2379 Q2 A):
  // information after the save, never a hold. Set only by a card that answered
  // with app_notes (none below sparring), cleared by the next issue. `names`
  // names each member the notes are about, from the roster or the group report.
  const [savedNotes, setSavedNotes] = useState<{ answer: NotesAnswer; names: Record<string, string> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  /* Whether the LIST read failed, kept apart from errorMessage on purpose.
     errorMessage also carries write-path validation ("Pick an athlete."), and
     hanging the empty state off it would turn a form slip into "your cards
     could not be read" -- a false claim in the other direction. */
  const [cardsUnreadable, setCardsUnreadable] = useState(false);
  /* The same distinction for the drill list. A card now requires a drill, so an
     empty drill list decides whether the form can be used at all -- and "this
     gym has no drills" and "the list did not load" call for different actions.
     A coach told to add drills that already exist has been sent the wrong way. */
  const [drillsUnreadable, setDrillsUnreadable] = useState(false);
  /* The same distinction for the two target pickers. A picker with nothing in
     it after a failed read is not an empty gym: it says it could not be read,
     offers a retry, and Issue says why it cannot go on. */
  const [rosterUnreadable, setRosterUnreadable] = useState(false);
  const [programsUnreadable, setProgramsUnreadable] = useState(false);
  // One drill's instruction open at a time, from the form or from an issued
  // card. Reading only: every read behind it is a GET (W-D4B).
  const instruction = useDrillOpener();

  // signal is optional so the verify/dispute path can refresh the list
  // without owning a controller; the mount effect passes its own.
  const loadCards = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch(`${apiBase()}/api/pilot/coach/cards`, { credentials: 'include', signal });
    if (!res.ok) throw new Error(`Failed to load cards: ${res.status}`);
    const data = (await res.json()) as { items?: IssuanceGroup[]; workouts?: unknown };
    if (signal?.aborted) return;
    // Workouts this screen cannot read are a failed list read, in this
    // screen's own words: never the steps drawn as loose cards.
    let workouts: IssuedWorkoutView[];
    try {
      workouts = readIssuedWorkouts(data.workouts);
    } catch (error) {
      console.error({ event: 'coach-cards-workouts-unreadable', error });
      throw new Error('The workouts of the card list could not be read.', { cause: error });
    }
    setGroups(arrangeGroups(data.items || [], workouts));
    // A read that succeeded clears the flag, so a recovered page stops
    // claiming it could not be read.
    setCardsUnreadable(false);
  }, []);

  // The athlete a link handed to this page (lane AS-11, CF-15; Passbook's
  // line): undefined until it is taken, once, on the first mount; then the id
  // until the roster answers, then null.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);

  // The roster and the program list, read on mount and again by "Try again".
  // A refused answer or a failed read marks that picker unreadable; a read
  // that succeeds clears the mark. Who is listed is exactly what the server
  // answers (programs: active ones only).
  // Each read takes a ticket; an answer that is not the newest read of its
  // list is dropped, so a slow older read never lands over a newer one.
  const rosterTicket = useRef(0);
  const programsTicket = useRef(0);
  const loadPickers = useCallback(async (signal?: AbortSignal, only?: { roster: boolean; programs: boolean }) => {
    const readRoster = async () => {
      const ticket = ++rosterTicket.current;
      const stale = () => signal?.aborted || ticket !== rosterTicket.current;
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal });
        if (!res.ok) throw new Error('roster refused');
        const data = (await res.json()) as { items?: RosterAthlete[] };
        if (stale()) return;
        const items = data.items || [];
        setRoster(items);
        setRosterUnreadable(false);
        // The card form opens on "One athlete" (the page's first mode) with
        // that athlete chosen (AS-11 Q2b = A), only if this roster, which
        // the server answers, lists them. Nothing is issued: the coach still
        // picks the drill and presses Issue. The form shows only once the
        // drill list, read after this, is in, so the coach cannot have
        // changed the mode or chosen anyone before this runs.
        const arriving = arrivalAthleteRef.current;
        arrivalAthleteRef.current = null;
        if (arriving && items.some((athlete) => athlete.athlete_id === arriving)) {
          setForm((prev) => ({ ...prev, athlete_id: arriving }));
        }
      } catch {
        if (!stale()) setRosterUnreadable(true);
      }
    };
    const readPrograms = async () => {
      const ticket = ++programsTicket.current;
      const stale = () => signal?.aborted || ticket !== programsTicket.current;
      try {
        const res = await fetch(`${apiBase()}/api/pilot/admin/programs`, { credentials: 'include', signal });
        if (!res.ok) throw new Error('programs refused');
        const data = (await res.json()) as { items?: ProgramOption[] };
        if (stale()) return;
        // Archived programs keep their history but are not offered new
        // work from this form.
        setPrograms((data.items || []).filter((program) => program.status === 'active'));
        setProgramsUnreadable(false);
      } catch {
        if (!stale()) setProgramsUnreadable(true);
      }
    };
    await Promise.all([only && !only.roster ? undefined : readRoster(), only && !only.programs ? undefined : readPrograms()]);
  }, []);

  // "Try again" on a picker: reads again only the list(s) that could not be
  // read, unaborted (a retry is not tied to the mount effect). A list that
  // loaded is never re-read, so it cannot be flagged by a later failure.
  const retryPickers = () => {
    void loadPickers(undefined, { roster: rosterUnreadable, programs: programsUnreadable });
  };

  // Four reads on mount, every one of them abortable. Same shape as
  // components/usePilotSession.ts: one controller for the effect, every
  // fetch carries its signal, every setState is gated on the signal, and
  // the cleanup aborts. Without it a coach who leaves the page mid-load
  // gets state written into an unmounted tree -- and, worse on this page,
  // `setLoading(false)` in a finally block that runs after the abort would
  // swap "Loading cards…" for the "No cards issued yet" empty state, which
  // is a claim about the gym rather than about the request.
  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(COACH_CARDS_PAGE);
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      // Whether this load learned anything about the drill list: read it, or
      // was refused it. A throw before that point -- a rejected fetch, a body
      // that is not JSON -- leaves the drill list UNKNOWN, and the catch below
      // must say so rather than let an empty array read as "this gym has no
      // drills". A throw after it (the card list) says nothing about drills.
      let drillStateKnown = false;
      try {
        setLoading(true);
        const [, drillsRes] = await Promise.all([
          loadPickers(signal),
          fetch(`${apiBase()}/api/pilot/drills`, { credentials: 'include', signal }),
        ]);
        if (signal.aborted) return;

        if (drillsRes.ok) {
          // DrillLibraryResponse is the route's own body type, imported so a
          // renamed key breaks the build instead of emptying the list.
          const data = (await drillsRes.json()) as Partial<DrillLibraryResponse>;
          if (signal.aborted) return;
          setDrills((data.items || []).filter((drill) => drill.active));
        } else {
          setDrillsUnreadable(true);
        }
        drillStateKnown = true;
        await loadCards(signal);
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        if (!drillStateKnown) setDrillsUnreadable(true);
        setCardsUnreadable(true);
        setErrorMessage(error instanceof Error ? error.message : 'Failed to load');
      } finally {
        // The empty state must not be revealed by a load this page abandoned.
        if (!signal.aborted) setLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [loadCards, loadPickers]);

  const onLibraryPick = (drillId: string) => {
    // Instructions opened for the previous pick describe a drill that is no
    // longer the one being issued.
    if (instruction.openKey?.startsWith('picked:')) instruction.close({ returnFocus: false });
    const drill = drills.find((item) => item.drill_id === drillId);
    if (!drill) {
      setForm((prev) => ({ ...prev, drill_id: '' }));
      return;
    }
    setForm((prev) => ({
      ...prev,
      drill_id: drill.drill_id,
      drill_difficulty: drill.difficulty || 'intermediate',
    }));
  };

  // The picked drill, so its wording can be SHOWN as what the athlete will read
  // without being editable.
  const pickedDrill = drills.find((drill) => drill.drill_id === form.drill_id) ?? null;
  const pickedKey = pickedDrill ? `picked:${pickedDrill.drill_id}` : null;
  const pickedOpen = pickedKey !== null && instruction.openKey === pickedKey;

  // Before issuing: the exact reference version this gym adopted, by the
  // pointer the operational drill carries -- never a name match.
  const togglePickedInstructions = () => {
    if (!pickedDrill?.reference_drill_id || !pickedKey) return;
    if (pickedOpen) {
      instruction.close();
      return;
    }
    const referenceDrillId = pickedDrill.reference_drill_id;
    instruction.open(pickedKey, 'card-picked-instructions', (signal) => readReferenceInstruction(referenceDrillId, signal));
  };

  // After issuing: the instruction the card links to, resolved on the server
  // from the card itself -- so a drill the gym has since retired still opens,
  // at the version the card was issued against.
  const toggleGroupInstructions = (groupKey: string, assignmentId: string) => {
    const key = `group:${groupKey}`;
    if (instruction.openKey === key) {
      instruction.close();
      return;
    }
    instruction.open(key, `card-group-instructions-${groupKey}`, (signal) => readAssignmentInstruction(assignmentId, signal));
  };

  // After a write that SUCCEEDED the list is read again. If that read fails,
  // the write is not what failed: the list says it could not be read (which is
  // not a statement that nothing was issued), and no "Failed" alert is raised
  // over a card the athlete already has or a completion already verified.
  const reloadCardsAfterWrite = async () => {
    try {
      await loadCards();
    } catch {
      setCardsUnreadable(true);
    }
  };

  const handleIssue = async () => {
    setErrorMessage('');
    // The last save's notes never stand beside a new attempt, even one refused below.
    setSavedNotes(null);
    if (mode === 'athlete' && !form.athlete_id) {
      setErrorMessage(rosterUnreadable
        ? 'The athlete list could not be read, so a card cannot be issued to one athlete. Try again.'
        : 'Pick an athlete.');
      return;
    }
    if (mode === 'program' && !form.program_id) {
      setErrorMessage(programsUnreadable
        ? 'The program list could not be read, so a card cannot be issued to a program. Try again.'
        : 'Pick a program.');
      return;
    }
    if (!form.drill_id) {
      setErrorMessage('Pick a drill from this gym\'s library.');
      return;
    }
    setBusy(true);
    try {
      // drill_id and nothing that names the drill in words -- the server
      // snapshots the wording from the drill, and refuses a request that tries
      // to supply it.
      const body: Record<string, unknown> = {
        drill_id: form.drill_id,
        drill_difficulty: form.drill_difficulty,
      };
      if (mode === 'athlete') body.athlete_id = form.athlete_id;
      else body.program_id = form.program_id;
      if (form.rep_count.trim()) body.rep_count = Number(form.rep_count);
      if (form.duration_minutes.trim()) body.duration_minutes = Number(form.duration_minutes);
      if (form.frequency_per_week.trim()) body.frequency_per_week = Number(form.frequency_per_week);
      if (form.due_date) body.due_date = form.due_date;

      const res = await fetch(`${apiBase()}/api/pilot/coach/cards`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || `Issue failed (${res.status})`);
      }
      const payload = await res.json().catch((error: unknown) => {
        // A 201 whose body cannot be read: its notes could not be checked, never
        // "none". The failure shown below is this screen's existing handling of
        // an unreadable answer, unchanged here.
        setSavedNotes({ answer: 'not_checked', names: {} });
        throw error;
      });
      // A group issue answers with the issued/skipped report; it is shown
      // verbatim so the coach knows exactly who got the card and who did not.
      setReport(mode === 'program' ? (payload as IssuanceReport) : null);
      // app_notes is absent below sparring (nothing to show) and null when the
      // notes could not be checked, which is said, never read as none.
      if (payload && typeof payload === 'object' && 'app_notes' in payload) {
        const names: Record<string, string> = {};
        for (const entry of mode === 'program' ? (payload as IssuanceReport).issued ?? [] : []) names[entry.athlete_id] = entry.athlete_name;
        const picked = roster.find((athlete) => athlete.athlete_id === form.athlete_id);
        if (mode === 'athlete' && picked) names[picked.athlete_id] = picked.full_name || picked.athlete_id;
        setSavedNotes({ answer: readNotesAnswer((payload as { app_notes: unknown }).app_notes), names });
      } else if (!payload || typeof payload !== 'object') {
        setSavedNotes({ answer: 'not_checked', names: {} });
      }
      if (instruction.openKey?.startsWith('picked:')) instruction.close({ returnFocus: false });
      setForm({ ...EMPTY_FORM });
      await reloadCardsAfterWrite();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to issue card');
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async (card: CoachCard, completion: CardCompletion, verified: boolean) => {
    setBusy(true);
    setErrorMessage('');
    try {
      const res = await fetch(`${apiBase()}/api/pilot/progression/completions`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          completion_id: completion.completion_id,
          athlete_id: card.athlete_id,
          verify: true,
          verified,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || 'Verify failed');
      }
      await reloadCardsAfterWrite();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Verify failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/cards" allowedRoles={['coach']} room="floor" showShellHeader={false}>
      <div className={newLook ? s.desk : 'space-y-[var(--s5)]'} data-surface={newLook ? 'kiosk' : undefined}>
        <header className={newLook ? undefined : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'}>
          <p className="t-eyebrow">Coach Cards</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Coach Cards</h1>
          <ClusterNav cluster="planning" />
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            A card goes to one athlete or to a whole program. The athlete sees it on their progression page,
            logs completions against it, and you verify here. No gap required.
          </p>
        </header>

        {errorMessage && (
          <div className="alert alert--warning" role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title">Failed</p>
              <p className="alert-msg">{errorMessage}</p>
            </div>
          </div>
        )}

        {/* Issue form */}
        <section {...sheet(s.blank, 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]')}>
          <h2 className="t-command text-[length:var(--t-lg)]">Issue a Card</h2>

          {/* Since W-D3 a card requires a drill from this gym's library, so the
              form is shown only when there is one to pick. A form whose submit
              can never succeed is a dead end dressed as a control. These are
              plain text rather than a second alert: the page's one critical
              alert is reserved for write failures, and neither of these is. */}
          {drillsUnreadable && (
            <p className="t-body mt-[var(--s4)] text-[color:var(--bone-300)]">
              The gym&apos;s drill library did not load, so a card cannot be issued right now. This is a failure to
              load, not an empty library.
            </p>
          )}

          {!drillsUnreadable && !loading && drills.length === 0 && (
            <div className="mt-[var(--s4)] space-y-[var(--s2)]">
              <p className="t-body text-[color:var(--bone-300)]">
                This gym has no drills to issue yet. Every card is built from a drill in the gym&apos;s own library --
                add one there, or promote one from the reference library, and it will appear here.
              </p>
              <Link href="/coach/drills" className="t-label">Open the Drill Library</Link>
            </div>
          )}

          {!drillsUnreadable && drills.length > 0 && (<>
          <div className="mt-[var(--s4)] flex gap-[var(--s2)]" role="group" aria-label="Card target">
            <button
              type="button"
              className={mode === 'athlete' ? 'btn' : 'btn btn--ghost'}
              aria-pressed={mode === 'athlete'}
              onClick={() => setMode('athlete')}
            >
              One athlete
            </button>
            <button
              type="button"
              className={mode === 'program' ? 'btn' : 'btn btn--ghost'}
              aria-pressed={mode === 'program'}
              onClick={() => setMode('program')}
            >
              Whole program
            </button>
          </div>

          <div className="mt-[var(--s4)] grid grid-cols-1 gap-[var(--s4)] md:grid-cols-2">
            {mode === 'athlete' ? (
              <div className="field">
                <label htmlFor="card-athlete" className="t-label">Athlete</label>
                <select
                  id="card-athlete"
                  className="select"
                  value={form.athlete_id}
                  onChange={(e) => setForm((prev) => ({ ...prev, athlete_id: e.target.value }))}
                >
                  <option value="">Choose from roster…</option>
                  {roster.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>
                      {athlete.full_name || athlete.athlete_id}
                    </option>
                  ))}
                </select>
                {rosterUnreadable && (
                  <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" role="status">
                    The athlete list could not be read.{' '}
                    <button type="button" className="btn btn--ghost" onClick={retryPickers}>Try again</button>
                  </p>
                )}
              </div>
            ) : (
              <div className="field">
                <label htmlFor="card-program" className="t-label">Program</label>
                <select
                  id="card-program"
                  className="select"
                  value={form.program_id}
                  onChange={(e) => setForm((prev) => ({ ...prev, program_id: e.target.value }))}
                >
                  <option value="">Choose a program…</option>
                  {programs.map((program) => (
                    <option key={program.program_id} value={program.program_id}>
                      {program.program_name} ({program.active_member_count} active)
                    </option>
                  ))}
                </select>
                {programsUnreadable && (
                  <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" role="status">
                    The program list could not be read.{' '}
                    <button type="button" className="btn btn--ghost" onClick={retryPickers}>Try again</button>
                  </p>
                )}
              </div>
            )}

            <div className="field">
              <label htmlFor="card-drill" className="t-label">Drill</label>
              <select
                id="card-drill"
                className="select"
                value={form.drill_id}
                onChange={(e) => onLibraryPick(e.target.value)}
                required
              >
                <option value="">Select a drill…</option>
                {drills.map((drill) => (
                  <option key={drill.drill_id} value={drill.drill_id}>{drill.name}</option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="card-difficulty" className="t-label">Difficulty</label>
              <select
                id="card-difficulty"
                className="select"
                value={form.drill_difficulty}
                onChange={(e) => setForm((prev) => ({ ...prev, drill_difficulty: e.target.value }))}
              >
                <option value="beginner">beginner</option>
                <option value="intermediate">intermediate</option>
                <option value="advanced">advanced</option>
                <option value="elite">elite</option>
              </select>
            </div>

            {/* Read-only, and that is the point: this is the wording the
                athlete will see, taken from the drill. It used to be a title
                and a description the coach typed, which replaced the drill's
                own wording. */}
            {pickedDrill && (
              <div className="field md:col-span-2">
                <p className="t-label">What the athlete will see</p>
                <p className="font-semibold text-[color:var(--bone-100)]">{pickedDrill.name}</p>
                {pickedDrill.focus && (
                  <p className="t-body text-[color:var(--bone-300)]">{pickedDrill.focus}</p>
                )}
                {/* The full drill, read before it is issued: safety, scaling,
                    stop rules. A drill this gym wrote itself has no reference
                    instruction, and says so rather than offering a dead control. */}
                {pickedDrill.reference_drill_id ? (
                  <div>
                    <button
                      type="button"
                      id="card-picked-instructions"
                      className="btn btn--ghost"
                      aria-expanded={pickedOpen}
                      aria-label={`${pickedOpen ? 'Hide' : 'View'} instructions: ${pickedDrill.name}`}
                      onClick={togglePickedInstructions}
                    >
                      {pickedOpen ? 'Hide instructions' : 'View instructions'}
                    </button>
                    {pickedOpen && (
                      <CoachInstructionPanel loading={instruction.loading} failed={instruction.failed} opened={instruction.opened} />
                    )}
                  </div>
                ) : (
                  <p className="t-muted text-[length:var(--t-xs)]">
                    Written by this gym, so there are no reference instructions to open.
                  </p>
                )}
              </div>
            )}

            <div className="field">
              <label htmlFor="card-reps" className="t-label">Reps (optional)</label>
              <input
                id="card-reps"
                type="number"
                min={0}
                className="input"
                value={form.rep_count}
                onChange={(e) => setForm((prev) => ({ ...prev, rep_count: e.target.value }))}
              />
            </div>

            <div className="field">
              <label htmlFor="card-duration" className="t-label">Duration, minutes (optional)</label>
              <input
                id="card-duration"
                type="number"
                min={0}
                className="input"
                value={form.duration_minutes}
                onChange={(e) => setForm((prev) => ({ ...prev, duration_minutes: e.target.value }))}
              />
            </div>

            <div className="field">
              <label htmlFor="card-frequency" className="t-label">Sessions per week (optional)</label>
              <input
                id="card-frequency"
                type="number"
                min={1}
                className="input"
                value={form.frequency_per_week}
                onChange={(e) => setForm((prev) => ({ ...prev, frequency_per_week: e.target.value }))}
              />
              {/* Honest statement of touchAssignmentProgress's no-frequency
                  rule rather than a silently imposed default. */}
              <p className="t-muted mt-[var(--s2)] text-[length:var(--t-xs)]">
                Left blank, each logged session counts 25% and four logs complete the card.
              </p>
            </div>

            <div className="field">
              <label htmlFor="card-due" className="t-label">Due date (optional)</label>
              <input
                id="card-due"
                type="date"
                className="input"
                value={form.due_date}
                onChange={(e) => setForm((prev) => ({ ...prev, due_date: e.target.value }))}
              />
            </div>
          </div>

          <div className="mt-[var(--s4)]">
            <button type="button" className="btn" disabled={busy} onClick={() => void handleIssue()}>
              {busy ? 'Issuing…' : mode === 'program' ? 'Issue to program' : 'Issue card'}
            </button>
          </div>
          {savedNotes && (
            <div className="mt-[var(--s4)]" data-testid="cards-app-notes">
              <AppNotesList answer={savedNotes.answer} whoOf={(id) => savedNotes.names[id] ?? 'a member of this group'} />
            </div>
          )}
          </>)}
        </section>

        {/* Group issuance report, verbatim */}
        {report && (
          <section data-kept="" {...sheet(s.report, 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]')} aria-label="Issuance report">
            <h2 className="t-command text-[length:var(--t-lg)]">Issued to {report.program_name}</h2>
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
              {report.issued.length} issued,{' '}
              {report.skipped.length + (report.skipped_medical_restriction?.length ?? 0)} skipped.
            </p>
            {report.issued.length > 0 && (
              <div className="mt-[var(--s3)]">
                <p className="t-label">Issued</p>
                <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
                  {report.issued.map((entry) => (
                    <li key={entry.athlete_id} className="t-body text-[length:var(--t-sm)]">{entry.athlete_name}</li>
                  ))}
                </ul>
              </div>
            )}
            {report.skipped.length > 0 && (
              <div className="mt-[var(--s3)]">
                <p className="t-label">Skipped — not open to you</p>
                <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
                  {report.skipped.map((entry) => (
                    <li key={entry.athlete_id} className="t-body text-[length:var(--t-sm)]">{entry.athlete_name}</li>
                  ))}
                </ul>
              </div>
            )}
            {/* Lane P22b (Q3). Only coach, organization admin and admin can
                issue a group card (coach/cards route), and all three may read
                restrictions, so the reason is shown as it is. */}
            {(report.skipped_medical_restriction?.length ?? 0) > 0 && (
              <div className="mt-[var(--s3)]" data-testid="cards-skipped-medical-restriction">
                <p className="t-label">Skipped — USA Boxing medical restriction on file</p>
                <ul className="mt-[var(--s2)] space-y-[var(--s1)]">
                  {report.skipped_medical_restriction?.map((entry) => (
                    <li key={entry.athlete_id} className="t-body text-[length:var(--t-sm)]">{entry.athlete_name}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* Issued cards, grouped by issuance */}
        <section className={newLook ? s.box : undefined}>
          <h2 className="t-command mb-[var(--s4)] text-[length:var(--t-lg)]">My Cards</h2>
          {loading ? (
            <p className="t-body text-[color:var(--bone-300)]">Loading cards…</p>
          ) : cardsUnreadable ? (
            /* The comment above this file's abort guard already calls this
               string "a claim about the gym rather than about the request".
               It was guarded against aborts and not against failures, so a
               coach who believed it re-issued cards a child already has. */
            <div {...sheet(`${s.card} ${s.unread}`, 'mat-leather rounded-[var(--r-lg)] border-2 border-[var(--restricted)]')}>
              <div className="empty" style={{ padding: 'var(--s6) var(--s5)' }}>
                <p className="empty-msg mx-auto text-[var(--restricted-ink)]">
                  Your cards could not be read — not a statement that none were issued.
                </p>
              </div>
            </div>
          ) : groups.length === 0 ? (
            <div {...sheet(s.card, 'mat-leather rounded-[var(--r-lg)]')}>
              <div className="empty" style={{ padding: 'var(--s6) var(--s5)' }}>
                <p className="empty-msg mx-auto">No cards issued yet</p>
              </div>
            </div>
          ) : (
            <div className={newLook ? s.cards : 'space-y-[var(--s4)]'}>
              {groups.map((group) => {
                const first = group.cards[0];
                const workout = group.workout;
                const stepOf = new Map((workout?.steps ?? []).map((step) => [step.assignment_id, step]));
                const groupKey = workout ? `workout-${workout.issue_id}` : group.issuance_id ?? first.assignment_id;
                const groupOpen = instruction.openKey === `group:${groupKey}`;
                const groupName = first.drill_display_name || first.drill_name;
                return (
                  <div
                    key={groupKey}
                    {...sheet(s.card, 'mat-leather rounded-[var(--r-lg)] p-[var(--s4)]')}
                    data-testid={workout ? 'issued-workout' : undefined}
                  >
                    <div className="flex flex-wrap items-center gap-[var(--s3)]">
                      <p className="font-semibold text-[color:var(--bone-100)]">
                        {workout ? workout.template_name : first.drill_display_name || first.drill_name}
                      </p>
                      {workout ? (
                        <>
                          <span className="t-label">
                            workout · {group.cards.length === 1 ? '1 step' : `${group.cards.length} steps`}
                          </span>
                          <span className="t-body font-semibold">{first.athlete_name}</span>
                        </>
                      ) : group.issuance_id ? (
                        <span className="badge badge--monitor"><i aria-hidden="true">◉</i>group · {group.cards.length}</span>
                      ) : (
                        <span className="badge badge--cleared"><i aria-hidden="true">✓</i>individual</span>
                      )}
                      <span className="t-data text-[length:var(--t-xs)] text-[color:var(--bone-400)]">
                        {formatGymStamp(group.assigned_at)}
                      </span>
                      {first.due_date && (
                        <span className="t-data text-[length:var(--t-xs)] text-[color:var(--bone-400)]">
                          due {formatCalendarDay(first.due_date)}
                        </span>
                      )}
                    </div>
                    {/* A workout is many drills: each step shows its own description below. */}
                    {!workout && (
                      <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                        {first.drill_display_description || first.drill_description}
                      </p>
                    )}
                    {/* A legacy card has no drill behind it, so nothing to open. */}
                    {!workout && first.drill_id && (
                      <div className="mt-[var(--s2)]">
                        <button
                          type="button"
                          id={`card-group-instructions-${groupKey}`}
                          className="btn btn--ghost"
                          aria-expanded={groupOpen}
                          aria-label={`${groupOpen ? 'Hide' : 'View'} instructions: ${groupName}`}
                          onClick={() => toggleGroupInstructions(groupKey, first.assignment_id)}
                        >
                          {groupOpen ? 'Hide instructions' : 'View instructions'}
                        </button>
                        {groupOpen && (
                          <CoachInstructionPanel loading={instruction.loading} failed={instruction.failed} opened={instruction.opened} />
                        )}
                      </div>
                    )}

                    <ul className="mt-[var(--s3)] space-y-[var(--s2)]">
                      {group.cards.map((card, index) => {
                        const step = stepOf.get(card.assignment_id);
                        const before = index > 0 ? stepOf.get(group.cards[index - 1].assignment_id) : undefined;
                        const stepOpen = instruction.openKey === `group:${card.assignment_id}`;
                        const stepName = step ? `Step ${step.ordinal}, ${card.drill_display_name || card.drill_name}` : '';
                        return (
                          <li key={card.assignment_id} className={newLook ? s.line : 'mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]'}>
                            {/* The block's name, on the first step of each run of a block, so
                                the list holds one item per step and no others. */}
                            {step && step.block !== before?.block && (
                              <p className="t-label mb-[var(--s2)]">{step.block.replace(/_/g, ' ')}</p>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                              <p className="t-body font-semibold">
                                {step ? `Step ${step.ordinal} · ${card.drill_display_name || card.drill_name}` : card.athlete_name}
                              </p>
                              <p className="t-data text-[length:var(--t-xs)] text-[color:var(--bone-400)]">
                                {card.completion_percentage}% · {card.status.replaceAll('_', ' ')}
                              </p>
                            </div>
                            {step && (
                              <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                                {card.drill_display_description || card.drill_description}
                              </p>
                            )}
                            {step && <StepNotes step={step} />}
                            {/* Each step is its own drill, so each opens its own instructions. */}
                            {step && card.drill_id && (
                              <div className="mt-[var(--s2)]">
                                <button
                                  type="button"
                                  id={`card-group-instructions-${card.assignment_id}`}
                                  className="btn btn--ghost"
                                  aria-expanded={stepOpen}
                                  aria-label={`${stepOpen ? 'Hide' : 'View'} instructions: ${stepName}`}
                                  onClick={() => toggleGroupInstructions(card.assignment_id, card.assignment_id)}
                                >
                                  {stepOpen ? 'Hide instructions' : 'View instructions'}
                                </button>
                                {stepOpen && (
                                  <CoachInstructionPanel loading={instruction.loading} failed={instruction.failed} opened={instruction.opened} chosenScale={step.scale_level} />
                                )}
                              </div>
                            )}
                            {card.completions.length > 0 && (
                              <div className="mt-[var(--s2)] space-y-[var(--s2)]">
                                {card.completions.map((completion) => (
                                  <div
                                    key={completion.completion_id}
                                    className="flex flex-wrap items-center justify-between gap-[var(--s2)]"
                                  >
                                    <div>
                                      <span className="t-data text-[length:var(--t-xs)]">{formatGymStamp(completion.completed_at)}</span>
                                      <span className="t-data ml-[var(--s2)] text-[length:var(--t-xs)] text-[color:var(--bone-400)]">
                                        {completion.verification_status}
                                      </span>
                                      <p className="t-muted mt-[var(--s1)] text-[length:var(--t-xs)]" data-testid="completion-reps">
                                        {completion.reps_completed != null ? `Reps: ${completion.reps_completed}` : 'Reps not given'}
                                      </p>
                                      {completion.notes ? (
                                        <p className="t-muted mt-[var(--s1)] text-[length:var(--t-xs)]">{completion.notes}</p>
                                      ) : null}
                                    </div>
                                    {completion.verification_status === 'disputed' && (
                                      <div className="flex gap-[var(--s2)]">
                                        {/* A disputed log can be verified later; it counts again (20C-F1). */}
                                        <button
                                          type="button"
                                          className="btn btn--ghost"
                                          disabled={busy}
                                          onClick={() => void handleVerify(card, completion, true)}
                                        >
                                          Verify
                                        </button>
                                      </div>
                                    )}
                                    {completion.verification_status === 'verified' && (
                                      <div className="flex gap-[var(--s2)]">
                                        {/* A wrong Verify can be taken back: verified:false on the same route (22C-F2). */}
                                        <button
                                          type="button"
                                          className="btn btn--ghost"
                                          disabled={busy}
                                          onClick={() => void handleVerify(card, completion, false)}
                                        >
                                          Dispute
                                        </button>
                                      </div>
                                    )}
                                    {completion.verification_status === 'pending' && (
                                      <div className="flex gap-[var(--s2)]">
                                        <button
                                          type="button"
                                          className="btn btn--ghost"
                                          disabled={busy}
                                          onClick={() => void handleVerify(card, completion, true)}
                                        >
                                          Verify
                                        </button>
                                        <button
                                          type="button"
                                          className="btn btn--ghost"
                                          disabled={busy}
                                          onClick={() => void handleVerify(card, completion, false)}
                                        >
                                          Dispute
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </RoleStandaloneView>
  );
}
