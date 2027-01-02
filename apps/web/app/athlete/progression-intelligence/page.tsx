'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import StepNotes from '@/components/IssuedWorkoutStepNotes';
import RabbitHole from '@/components/RabbitHole';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import DrillDetail from '@/components/drills/DrillDetail';
import { readAssignmentInstruction } from '@/components/drills/drillInstructionRead';
import { useDrillOpener } from '@/components/drills/useDrillOpener';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateShort } from '@/src/lib/gymTime';
import { humanizeContactLevel, scaleLevelName } from '@/src/lib/drillPresentation';
import { orderAssignedWork, readDatedIssuedWorkouts, type DatedIssuedWorkout } from '@/src/lib/issuedWorkouts';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';
import { useTabInSight } from '@/components/look/useTabInSight';

import s from './BagRow.module.css';

/**
 * A part of this page in the look this device wears: the class it always had, or the bag row's own (BagRow.module.css).
 * `paper` is a sheet, a tape or a patch in that room: dark ink on it.
 */
type Hang = (old: string, own: string, paper?: boolean) => { className?: string; 'data-paper'?: true };
const hangIn = (newLook: boolean): Hang => (old, own, paper = false) =>
  newLook ? { className: own, ...(paper ? { 'data-paper': true as const } : {}) } : old ? { className: old } : {};
/** A size the old look writes on the element itself; the new one's is in its sheet. */
type Sized = (size: string) => { style?: { fontSize: string } };
const sizedIn = (newLook: boolean): Sized => (size) => (newLook ? {} : { style: { fontSize: `var(${size})` } });

const GAP_RABBIT_HOLE_CLASS = 'mat-paper mt-[var(--s4)] rounded-[var(--r-md)] border-l-4 border-[color:var(--brass-700)] p-[var(--s4)]';

/*
 * What an athlete reads when something on this page does not load.
 *
 * These lines used to be `Failed to fetch gaps: ${res.status}`,
 * `Failed to fetch assignments: ${res.status}` and `Log failed (${res.status})`
 * -- a stored HTTP status printed to a kid on a gym tablet, the same defect as
 * the raw review_state enum /athlete/video-analysis used to show. A status code
 * says nothing an athlete can act on, and "Failed" on its own reads as a
 * verdict on them rather than on the network. Each line says what did not
 * happen, what is still true, and what to do next.
 *
 * These are also the ONLY failure strings this page will show. `err.message` is
 * never rendered straight through: on a dead network the browser writes that
 * message itself, and what it writes is "Failed to fetch".
 */
const GAPS_DID_NOT_LOAD =
  'The gaps your coach wrote down did not load. Nothing is lost — they are still there. Try again in a minute.';
const DRILLS_DID_NOT_LOAD =
  'Your drills did not load. Nothing is lost — the work your coach assigned is still there. Try again in a minute.';
const SCREEN_DID_NOT_LOAD =
  'This screen did not load. Nothing is lost — your gaps and your drills are still there. Try again in a minute.';
const HISTORY_DID_NOT_LOAD =
  'Your history for this drill did not load. Nothing is lost — it is still there. Try again in a minute.';
const LOG_SAVED_NOT_READ =
  'Your log is saved. The numbers on this page have not been read again yet.';
const LOG_SAVED_HISTORY_NOT_READ =
  'Your log is saved. Your history for this drill has not been read again yet.';
const TOTALS_NOT_READ = 'These totals have not been read again since your log.';
const LOG_DID_NOT_SAVE =
  'That log did not save. What you typed is still in the box — try Save log again in a minute.';

// Pinned by e2e/athlete-journey.spec.ts, which asserts it is ABSENT on a
// session the gate just accepted.
const SESSION_UNRESOLVED = 'Unable to resolve athlete session. Sign in again.';

// Only copy written in this file reaches the athlete; anything else that
// arrives on an Error -- the browser's own network text, an API message
// written for a developer -- is logged instead.
const ATHLETE_LOAD_COPY: ReadonlySet<string> = new Set([
  GAPS_DID_NOT_LOAD,
  DRILLS_DID_NOT_LOAD,
  SCREEN_DID_NOT_LOAD,
]);

/*
 * Opening the drill a piece of work was issued against (OD-2026-09-19-001,
 * W-D4B). Same rules as the lines above: each says what is true and what to
 * do next, and none of them is a verdict on the athlete. "Nothing to open" and
 * "did not load" stay apart -- the first is a fact about the drill, the second
 * about the network, and they send a kid to different places.
 *
 * "Nothing to open" is ONE line whatever the reason, because the server sends
 * one state for all of them: whether the gym wrote the drill itself or took it
 * from the reference library, and whether it has since been retired, is how
 * the library is assembled and governed -- provenance an athlete's screen does
 * not carry (OD-2026-09-19-001 role projection).
 */
const DRILL_DID_NOT_LOAD = 'The drill did not load. Nothing about your assignment changed — try again in a minute.';
const DRILL_NOTHING_TO_OPEN =
  'There are no library instructions to open for this drill. What your coach wrote for this work is above — ask your coach how to run it.';

// Learning a drill and doing the work are different acts (OD-2026-09-19-001:
// reading instruction does not complete work, log performance or alter
// progression). The opened drill says so in words, and it offers no way to log:
// logging stays on the assignment, one Back away.
function learningIsNotLogging(status: string): string {
  if (status === 'completed') return 'This work is already logged as complete. Reading the drill does not change it.';
  if (status === 'cancelled') return 'Your coach cancelled this work. Reading the drill does not change it.';
  return 'Reading the drill does not log your work. When you have done it, go back to your assigned work and use Log completion.';
}

// Keyed by assignment, never by drill: two pieces of work can share a drill,
// and focus has to come back to the one that was opened.
const assignmentOpenerId = (assignmentId: string) => `assignment-open-${assignmentId}`;

interface ProgressionGap {
  gap_id: string;
  athlete_id: string;
  gap_type: string;
  gap_description: string;
  severity: string;
  status: string;
  created_at: string;
  updated_at?: string;
}

interface DrillAssignment {
  assignment_id: string;
  // The operational drill this work was issued against. Null on a legacy row
  // written before drills had identity: there is no drill to open, so no
  // opener is drawn (OD-2026-09-18-001 clause 1).
  drill_id?: string | null;
  // Null on a Coach Card -- work a coach issued directly, with no detection
  // gap behind it. getGapForAssignment already tolerates it (find over the
  // gaps list simply misses), so the card renders without an "Assigned for"
  // line rather than with an invented gap.
  gap_id: string | null;
  drill_name: string;
  drill_description: string;
  drill_display_name?: string;
  drill_display_description?: string;
  drill_difficulty: string;
  // The level of a single drill the coach issued at one (a workout's step carries its own).
  demand_level?: string | null;
  rep_count?: number;
  duration_minutes?: number;
  frequency_per_week?: number;
  due_date?: string;
  completion_percentage: number;
  status: string;
  created_at: string;
  // Who assigned it, as a name (OD-2026-10-06-025 ruling 2). The server sends
  // a family reader a name and never an account id; optional so a row from a
  // server that predates the field renders without the line, not blank.
  assigned_by_name?: string;
}

/**
 * The `workouts` of the assignments answer (src/lib/issuedWorkouts.ts), or a
 * failed load. Workouts this screen cannot read are NOT read as "no workouts":
 * drawing the steps as loose drills would show the athlete a workout out of
 * its order and call it whole. This screen draws the date each was issued and
 * who issued it, so a workout with no readable date, or a name that is not
 * text, is refused here too.
 */
function readDatedWorkouts(raw: unknown): DatedIssuedWorkout[] {
  try {
    return readDatedIssuedWorkouts(raw);
  } catch (cause) {
    throw new Error(DRILLS_DID_NOT_LOAD, { cause });
  }
}

/** Whether the drill still has its Log completion form. */
const canBeLogged = ({ status }: DrillAssignment) => status !== 'cancelled' && status !== 'completed';

interface AssignmentCompletion {
  completion_id: string;
  assignment_id: string;
  reps_completed?: number;
  notes: string;
  verification_status: string;
  completed_at: string;
  verified_at?: string;
}

const GapBadge = ({ severity }: { severity: string }) => {
  const rungs: Record<string, { className: string; glyph: string }> = {
    critical: { className: 'badge badge--restricted', glyph: '▲' },
    high: { className: 'badge badge--restricted', glyph: '▲' },
    medium: { className: 'badge badge--restricted', glyph: '▲' },
    low: { className: 'badge badge--cleared', glyph: '✓' },
  };
  const rung = rungs[severity] || rungs.medium;
  return <span className={rung.className}><i>{rung.glyph}</i>{severity}</span>;
};

const StatusBadge = ({ status, type }: { status: string; type: 'gap' | 'assignment' | 'completion' }) => {
  const statusRungs: Record<string, Record<string, { className: string; glyph: string } | null>> = {
    gap: {
      identified: { className: 'badge badge--monitor', glyph: '◉' },
      assigned: { className: 'badge badge--monitor', glyph: '◉' },
      in_progress: { className: 'badge badge--monitor', glyph: '◉' },
      completed: { className: 'badge badge--cleared', glyph: '✓' },
      deferred: null,
    },
    assignment: {
      assigned: { className: 'badge badge--monitor', glyph: '◉' },
      in_progress: { className: 'badge badge--monitor', glyph: '◉' },
      completed: { className: 'badge badge--cleared', glyph: '✓' },
      incomplete: { className: 'badge badge--restricted', glyph: '▲' },
      cancelled: null,
    },
    completion: {
      pending: { className: 'badge badge--restricted', glyph: '▲' },
      verified: { className: 'badge badge--cleared', glyph: '✓' },
      disputed: { className: 'badge badge--restricted', glyph: '▲' },
    },
  };

  const rung = statusRungs[type]?.[status];
  // TRAIN-3 PR c (30C-F3): a deferred gap reads as the plain words the coach page uses.
  const label = type === 'gap' && status === 'deferred' ? 'Put off for now' : status.replaceAll('_', ' ');
  if (!rung) {
    return <span className="badge badge--filed"><i>◌</i>{label}</span>;
  }
  return <span className={rung.className}><i>{rung.glyph}</i>{label}</span>;
};

const CompletionGauge = ({ percent }: { percent: number }) => {
  const clamped = Math.min(Math.max(percent, 0), 100);
  const deg = clamped * 1.8 - 90;
  return (
    <div className="gauge">
      <div className="gauge-bezel">
        <div className="gauge-face">
          <div className="gauge-ticks" />
          <div className="gauge-needle" style={{ ['--deg' as string]: `${deg}deg` }} />
          <div className="gauge-hub" />
        </div>
      </div>
      <div className="gauge-cap">Completion</div>
      <div className="gauge-val">{clamped}%</div>
    </div>
  );
};

/** The same number on the bag: tape wound round it as far as the work has gone. */
const WoundTape = ({ percent }: { percent: number }) => {
  const clamped = Math.min(Math.max(percent, 0), 100);
  return (
    <div className={s.wound}>
      <div className={s.round} aria-hidden="true"><i className={clamped === 100 ? s.whole : undefined} style={{ width: `${clamped}%` }} /></div>
      <div>Completion</div>
      <div className={s.far}>{clamped}%</div>
    </div>
  );
};

/*
 * THE TECHNICAL PROGRESSION ORDER (map item 16).
 *
 * The order is DERIVED on the server from the registry prerequisites (Jason
 * 2026-10-03: "A: Registry wins"), so this component never states an order of
 * its own. It has its own read and its own failure line: the path is the same
 * for every athlete, so the rest of the page loading or not says nothing about
 * it, and its failure must not blank the drills above.
 *
 * "Not mapped yet" is a fact about the APP, never about the athlete. An empty
 * list would read as "you have done nothing here"; for every family but
 * SKILL-01 the app simply cannot yet tell which drills belong to it.
 */
const PATH_DID_NOT_LOAD =
  'Your skill path did not load. Nothing is lost — try again in a minute.';
const NOT_MAPPED_YET =
  'Not mapped yet — the app cannot tell yet which of your drills belong here.';
const NONE_ASSIGNED_HERE = 'None of your assigned drills are in this family yet.';

type PathFamily = { familyId: string; name: string; prerequisites: { familyId: string; name: string }[] };
type PathRecord =
  | { state: 'mapped'; items: { assignment_id: string; drill_display_name: string; status: string }[] }
  | { state: 'not_mapped' };
type SkillPath = {
  steps: { step: number; families: PathFamily[] }[];
  acrossAll: { familyId: string; name: string; registryText: string }[];
  records: Record<string, PathRecord | undefined>;
  unlinked: number;
};

function FamilyRecordLine({ record, hang }: { record: PathRecord | undefined; hang: Hang }) {
  if (!record || record.state === 'not_mapped') {
    return <p {...hang('mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.noted)}>{NOT_MAPPED_YET}</p>;
  }
  if (record.items.length === 0) {
    return <p {...hang('mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.noted)}>{NONE_ASSIGNED_HERE}</p>;
  }
  return (
    <ul {...hang('mt-[var(--s2)] space-y-[var(--s2)]', s.mine)} aria-label="Your drills in this family">
      {record.items.map((item) => (
        <li key={item.assignment_id} {...hang('flex items-center justify-between gap-[var(--s3)]', s.one)}>
          <span className="text-[length:var(--t-md)] text-[color:var(--bone-100)]">{item.drill_display_name}</span>
          <StatusBadge status={item.status} type="assignment" />
        </li>
      ))}
    </ul>
  );
}

function SkillProgressionPath({ reloadToken, hang, sized }: { reloadToken: number; hang: Hang; sized: Sized }) {
  const [path, setPath] = useState<SkillPath | null>(null);
  const [failed, setFailed] = useState(false);
  // Whether a good answer is on screen: a failed re-read must not wipe it (20C-F4).
  const havePathRef = useRef(false);

  // Read when the screen opens, after the athlete's own log (`reloadToken` changes the read's
  // identity) and when the screen comes back into view. Each read aborts the one before it.
  const read = useCallback(async (signal: AbortSignal) => {
    void reloadToken;
    try {
      const res = await fetch(`${apiBase()}/api/pilot/athlete/skill-progression`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (signal.aborted) return;
      if (!res.ok) throw new Error(PATH_DID_NOT_LOAD, { cause: { status: res.status } });
      const data = (await res.json()) as Partial<SkillPath> | null;
      if (signal.aborted) return;
      // A body without the path's shape is a failed read, not an empty path.
      if (!data || !Array.isArray(data.steps) || !Array.isArray(data.acrossAll) || !data.records) {
        throw new Error(PATH_DID_NOT_LOAD);
      }
      havePathRef.current = true;
      setPath(data as SkillPath);
      setFailed(false);
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      // Logged, not displayed -- same rule as every other line on this page.
      console.error({ event: 'athlete-skill-path-load-failed', error: err });
      // The line only stands where there is no good answer to keep.
      if (!havePathRef.current) setFailed(true);
    }
  }, [reloadToken]);
  useRereadOnReturn(read);

  return (
    <section aria-labelledby="skill-path-heading" {...hang('mt-[var(--s6)]', s.path)}>
      <h2 id="skill-path-heading" {...hang('t-command mb-[var(--s2)]', s.name, true)} {...sized('--t-lg')}>
        Your Skill Path
      </h2>
      <p {...hang('mb-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.order)}>
        The order the gym builds boxing skills in. Each step needs the steps it lists first.
      </p>
      {failed ? (
        <p role="status" {...hang('text-[length:var(--t-md)] leading-relaxed text-[color:var(--restricted-ink)]', s.unread, true)}>
          {PATH_DID_NOT_LOAD}
        </p>
      ) : !path ? (
        <p className="working">Loading your skill path...</p>
      ) : (
        <>
          <ol {...hang('space-y-[var(--s4)]', s.string)}>
            {path.steps.map((step) => (
              // Every bag down the string wears the same tape: on a drill's bag tape is how far it has gone, and a step
              // with more of it than the next would read as something the athlete has or has not done.
              <li key={step.step} {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.link)}>
                <p {...hang('t-eyebrow', s.number)}>Step {step.step}</p>
                <div {...hang('mt-[var(--s3)] grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]', s.families)}>
                  {step.families.map((family) => (
                    <div key={family.familyId} {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.family, true)}>
                      <h3 {...hang('text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]', s.skill)}>{family.name}</h3>
                      <p {...hang('mt-[var(--s1)] t-data', s.needs)} {...sized('--t-md')}>
                        {family.prerequisites.length === 0
                          ? 'Starts here'
                          : `Needs: ${family.prerequisites.map((p) => p.name).join(', ')}`}
                      </p>
                      <FamilyRecordLine record={path.records[family.familyId]} hang={hang} />
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          {path.acrossAll.length > 0 && (
            <div {...hang('mt-[var(--s4)] mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.along)}>
              <p {...hang('t-eyebrow', s.number)}>Alongside every step</p>
              <div {...hang('mt-[var(--s3)] grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]', s.families)}>
                {path.acrossAll.map((family) => (
                  <div key={family.familyId} {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.family, true)}>
                    <h3 {...hang('text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]', s.skill)}>{family.name}</h3>
                    <FamilyRecordLine record={path.records[family.familyId]} hang={hang} />
                  </div>
                ))}
              </div>
            </div>
          )}
          {path.unlinked > 0 && (
            <p {...hang('mt-[var(--s4)] text-[length:var(--t-md)] text-[color:var(--bone-300)]', s.unlinked, true)}>
              {path.unlinked === 1
                ? '1 of your drills is not linked to a skill family yet, so it is not shown on this path.'
                : `${path.unlinked} of your drills are not linked to a skill family yet, so they are not shown on this path.`}
            </p>
          )}
        </>
      )}
    </section>
  );
}

export default function AthleteProgressionIntelligencePage() {
  const newLook = useRoomLook('myPath') === 'new';
  const hang = hangIn(newLook);
  const sized = sizedIn(newLook);
  const room = useRef<HTMLDivElement | null>(null);
  useTabInSight(room, newLook);
  const [athleteId, setAthleteId] = useState<string | null>(null);
  const [gaps, setGaps] = useState<ProgressionGap[]>([]);
  const [assignments, setAssignments] = useState<DrillAssignment[]>([]);
  const [workouts, setWorkouts] = useState<DatedIssuedWorkout[]>([]);
  const [completions, setCompletions] = useState<AssignmentCompletion[]>([]);
  // Assignments whose history read failed: not the same as "no completions" (20C-F9).
  const [historyUnread, setHistoryUnread] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // A failed read is not an empty record. This says which one the page is
  // looking at, so the empty state -- a claim about the athlete's COACH -- is
  // never made on the strength of a network failure.
  const [loadFailed, setLoadFailed] = useState(false);
  // The plain sentence the server gives this athlete for the gaps a rule found (TRAIN-1, 16C-F4),
  // held with the athlete it was read for so an answer for anyone else is never drawn. `sentences`
  // is null when the read failed: that is not the same as a gap with nothing to say.
  const [why, setWhy] = useState<{ athleteId: string; sentences: Record<string, string> | null }>({
    athleteId: '',
    sentences: {},
  });
  const [openWhy, setOpenWhy] = useState<ReadonlySet<string>>(new Set());
  const [reloadToken, setReloadToken] = useState(0);
  // DRILLOPEN-1 (24E-F6): the drills whose saved log the screen has not read back yet. The ref is
  // what the read consults; the state is what the cards draw. A drill leaves both only when a read
  // succeeded AND that drill's own history was read in it.
  const logsAwaitingReadRef = useRef<Set<string>>(new Set());
  // Which words each card gets. `logsUnread`: the whole re-read failed. `logsHistoryUnread`: the
  // re-read answered and only that drill's own history did not. Never both for one drill.
  const [logsUnread, setLogsUnread] = useState<ReadonlySet<string>>(new Set());
  const [logsHistoryUnread, setLogsHistoryUnread] = useState<ReadonlySet<string>>(new Set());
  // Try again is off while its read runs. A read that is replaced (the athlete came back to the
  // page) hands this to the read that replaced it, so it can never stay off.
  const [retryingRead, setRetryingRead] = useState(false);
  const [loggingAssignmentId, setLoggingAssignmentId] = useState<string | null>(null);
  const [logReps, setLogReps] = useState('');
  const [logNotes, setLogNotes] = useState('');
  const [logBusy, setLogBusy] = useState(false);
  // The drill whose log did not save, so the line that says so can stand in that drill's own form.
  const [logFailedFor, setLogFailedFor] = useState<string | null>(null);
  // One log per press (#1529): a ref, because two presses in one tick both
  // read the same `logBusy` and both got through.
  const logBusyRef = useRef(false);
  // TRAIN-3 (22C-F11): one id per intended save, kept until that save lands, so a retry after a
  // lost reply is the same completion. A different drill, count or note is a different save.
  const logKeyRef = useRef<{ signature: string; key: string } | null>(null);
  // Closing the form, or opening another drill's, ends that save: the next Save log is a new log
  // even if it reads the same. A retry keeps the form open, so it keeps its key.
  useEffect(() => {
    logKeyRef.current = null;
  }, [loggingAssignmentId]);
  // The drill opened from one assignment, if any. GET only -- see useDrillOpener.
  const drillOpener = useDrillOpener();
  const assignmentContextRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include' });
        const payload = (await response.json()) as { authenticated?: boolean; athlete_id?: string };
        if (!response.ok || !payload.authenticated || !payload.athlete_id) {
          throw new Error(SESSION_UNRESOLVED);
        }
        setAthleteId(payload.athlete_id);
      } catch (err) {
        // Logged, not displayed.
        console.error({ event: 'athlete-progression-session-failed', error: err });
        // A refused session is worth telling an athlete to sign in again. A
        // network that never answered is not -- that advice would send a kid
        // to the login screen over a dropped tablet connection.
        setErrorMessage(err instanceof Error && err.message === SESSION_UNRESOLVED ? SESSION_UNRESOLVED : SCREEN_DID_NOT_LOAD);
        setLoadFailed(true);
        setLoading(false);
      }
    })();
  }, []);

  // Whether this screen has had a good read: only the first read shows the loading state, so a
  // re-read after a log or on return never replaces the cards the athlete is looking at (20C-F4).
  const loadedOnceRef = useRef(false);

  const readPage = useCallback(async (signal: AbortSignal) => {
    if (!athleteId) return;
    void reloadToken; // a log changes this read's identity, so the hook reads again
    // The saved logs this read can speak for: a log saved after it began is not in its answer.
    const awaitingAtStart = new Set(logsAwaitingReadRef.current);
    try {
      if (!loadedOnceRef.current) setLoading(true);
      // Only a load error is cleared here: a log that did not save keeps its line through a re-read.
      setErrorMessage((current) => (current === LOG_DID_NOT_SAVE ? current : null));
      setLoadFailed(false);

      const gapsRes = await fetch(`${apiBase()}/api/pilot/progression/gaps?athlete_id=${encodeURIComponent(athleteId)}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal,
      });
      if (signal.aborted) return;
      // The status rides along on `cause` -- logged for diagnosis below, never rendered.
      if (!gapsRes.ok) throw new Error(GAPS_DID_NOT_LOAD, { cause: { status: gapsRes.status } });
      const gapsData = await gapsRes.json();
      if (signal.aborted) return;
      const nextGaps = gapsData.items || [];

      const assignRes = await fetch(`${apiBase()}/api/pilot/progression/assignments?athlete_id=${encodeURIComponent(athleteId)}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal,
      });
      if (signal.aborted) return;
      if (!assignRes.ok) throw new Error(DRILLS_DID_NOT_LOAD, { cause: { status: assignRes.status } });
      const assignData = await assignRes.json();
      if (signal.aborted) return;
      // Read before either is set, so the list is never drawn with its
      // assignments and without the shape that orders them.
      const issuedWorkouts = readDatedWorkouts(assignData.workouts);
      const nextAssignments = assignData.items || [];

      let nextCompletions: AssignmentCompletion[] = [];
      let nextUnread = new Set<string>();
      if (nextAssignments.length > 0) {
        const allCompletions: AssignmentCompletion[] = [];
        const unread = new Set<string>();
        for (const assignment of assignData.items) {
          const compRes = await fetch(`${apiBase()}/api/pilot/progression/completions?assignment_id=${assignment.assignment_id}`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            signal,
          });
          if (signal.aborted) return;
          if (compRes.ok) {
            const compData = await compRes.json();
            if (signal.aborted) return;
            allCompletions.push(...(compData.items || []));
          } else {
            console.error({ event: 'athlete-progression-history-failed', status: compRes.status });
            unread.add(assignment.assignment_id);
          }
        }
        nextCompletions = allCompletions;
        nextUnread = unread;
      }
      // Everything lands together after the last await, so a re-read that fails or is replaced
      // part-way never leaves new assignments beside the previous completions.
      setGaps(nextGaps);
      setAssignments(nextAssignments);
      setWorkouts(issuedWorkouts);
      setCompletions(nextCompletions);
      setHistoryUnread(nextUnread);
      // A saved log is read back once its drill is on the list and its own history was read.
      for (const id of awaitingAtStart) {
        if (!nextUnread.has(id) || !nextAssignments.some((a: DrillAssignment) => a.assignment_id === id)) {
          logsAwaitingReadRef.current.delete(id);
        }
      }
      // The read answered: what is still waiting is only a drill whose own history did not read.
      setLogsUnread(new Set());
      setLogsHistoryUnread(new Set(logsAwaitingReadRef.current));
      loadedOnceRef.current = true;
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      // Logged, not displayed -- the status and the stack stay available to
      // whoever is debugging the gym's tablet.
      console.error({ event: 'athlete-progression-load-failed', error: err });
      // A failed RE-read keeps the good screen as it was, with no alert over data that read fine.
      if (!loadedOnceRef.current) {
        setErrorMessage(err instanceof Error && ATHLETE_LOAD_COPY.has(err.message) ? err.message : SCREEN_DID_NOT_LOAD);
        setLoadFailed(true);
      } else if (logsAwaitingReadRef.current.size > 0) {
        // DRILLOPEN-1: this re-read follows a saved log, so the athlete is told the log is saved
        // and the numbers are old. A failed return to the page, with no saved log waiting, stays quiet.
        setLogsUnread(new Set(logsAwaitingReadRef.current));
        setLogsHistoryUnread(new Set());
      }
    } finally {
      // An aborted read hands the screen to the read that replaced it.
      if (!signal.aborted) {
        setLoading(false);
        setRetryingRead(false);
      }
    }
  }, [athleteId, reloadToken]);
  const rereadNow = useRereadOnReturn(readPage);

  // The athlete's own gap justification, through the route as it is (the athlete's session is the
  // only athlete it will answer for). A gap with no sentence has no "Why" control; nothing is made up.
  // Read again after a log (a new gap arrives with its reason, a failed first read is retried) and
  // when the screen comes back into view (21C-F5).
  const readWhy = useCallback(async (signal: AbortSignal) => {
    if (!athleteId) return;
    void reloadToken;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/progression/gap-justification?athlete_id=${encodeURIComponent(athleteId)}`,
        { credentials: 'include', signal },
      );
      if (signal.aborted) return;
      if (!response.ok) throw new Error('gap justification refused');
      const payload = (await response.json()) as { items?: Array<{ gap_id?: string; explanation?: string }> };
      if (signal.aborted) return;
      const sentences: Record<string, string> = {};
      for (const item of payload.items ?? []) {
        if (typeof item.gap_id === 'string' && typeof item.explanation === 'string' && item.explanation) {
          sentences[item.gap_id] = item.explanation;
        }
      }
      setWhy({ athleteId, sentences });
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      console.error({ event: 'athlete-gap-justification-failed', error: err });
      // A failed re-read keeps the reasons already read for this athlete.
      setWhy((current) => (current.athleteId === athleteId && current.sentences ? current : { athleteId, sentences: null }));
    }
  }, [athleteId, reloadToken]);
  useRereadOnReturn(readWhy);

  const handleLogCompletion = async (assignmentId: string) => {
    if (!athleteId || logBusyRef.current) return;
    logBusyRef.current = true;
    setLogBusy(true);
    try {
      const body: Record<string, unknown> = {
        assignment_id: assignmentId,
        athlete_id: athleteId,
      };
      if (logReps.trim()) body.reps_completed = Number(logReps);
      if (logNotes.trim()) body.notes = logNotes.trim();
      const signature = JSON.stringify([assignmentId, body.reps_completed ?? null, body.notes ?? null]);
      if (logKeyRef.current?.signature !== signature) {
        logKeyRef.current = { signature, key: crypto.randomUUID() };
      }
      body.completion_key = logKeyRef.current.key;

      const res = await fetch(`${apiBase()}/api/pilot/progression/completions`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        // The API's `error` field is written for a developer -- "Assignment
        // does not belong to the specified athlete", "Forbidden", "Not found"
        // -- and none of it is a sentence to hand a child who just finished
        // their reps. It rides on `cause` to the log instead.
        throw new Error(LOG_DID_NOT_SAVE, { cause: { status: res.status, detail } });
      }
      logKeyRef.current = null;
      logsAwaitingReadRef.current.add(assignmentId);
      setLoggingAssignmentId(null);
      setLogReps('');
      setLogNotes('');
      setErrorMessage(null);
      setReloadToken((t) => t + 1);
    } catch (err) {
      // Logged, not displayed.
      console.error({ event: 'athlete-progression-log-failed', error: err });
      // A failed log is not a failed read: the gaps and drills already on
      // screen were read fine and stay exactly where they are.
      setErrorMessage(LOG_DID_NOT_SAVE);
      // The key goes when that form is closed or changed (above): what was typed is then in no box to stand beside.
      setLogFailedFor(logKeyRef.current ? assignmentId : null);
    } finally {
      logBusyRef.current = false;
      setLogBusy(false);
    }
  };

  const getCompletionsForAssignment = (assignmentId: string) => {
    return completions.filter((c) => c.assignment_id === assignmentId);
  };

  const getGapForAssignment = (assignmentId: string) => {
    const assignment = assignments.find((a) => a.assignment_id === assignmentId);
    return gaps.find((g) => g.gap_id === assignment?.gap_id);
  };

  const openAssignmentDrill = (assignment: DrillAssignment) => {
    drillOpener.open(assignment.assignment_id, assignmentOpenerId(assignment.assignment_id), (signal) =>
      readAssignmentInstruction(assignment.assignment_id, signal),
    );
  };

  // Matched against the list on every render rather than stored, so an opened
  // drill can never outlive the assignment it was opened from.
  const openedAssignment = drillOpener.openKey
    ? assignments.find((a) => a.assignment_id === drillOpener.openKey) ?? null
    : null;
  const openedDrill = drillOpener.opened;
  // The step of an issued workout the opened assignment is, if it is one, so
  // the opened view carries the coach's note and levels the card carried.
  const openedStep = openedAssignment
    ? workouts.flatMap((workout) => workout.steps).find((step) => step.assignment_id === openedAssignment.assignment_id) ?? null
    : null;

  // The level a single drill was issued at, and that level's own contact once the drill is read: the drill's may be lower.
  const openedLevel = openedStep ? null : openedAssignment?.demand_level ?? null;
  const openedLevelContact = openedLevel ? openedDrill?.view?.scaleLevels.find((level) => level.level === openedLevel)?.contactLevel : null;

  // The assignment is what the athlete opened, so it is where focus lands --
  // the drill below it is what they came to read about it.
  useEffect(() => {
    if (drillOpener.openKey) assignmentContextRef.current?.focus();
  }, [drillOpener.openKey]);

  /* A link from the athlete's Floor names one assignment and what they came to
     do with it: `?assignment=<id>&intent=instruction` opens that assignment's
     drill instruction (a read -- it writes nothing), and `&intent=log` opens
     its Log completion form (nothing is written until they press Save log).
     The Floor links here rather than carrying its own copy of either control,
     so there is one opener and one log form.

     The id is only ever looked up in the list the server already returned for
     this athlete. An id that is not in it -- someone else's, a stale one, a
     typo -- matches nothing, and the page renders as though no link had been
     followed. It never widens what is read.

     Consumed once per page load, whatever the outcome: a saved log reloads the
     list, and that reload must not reopen what the athlete just closed. */
  const deepLinkConsumedRef = useRef(false);
  const focusLogFormForRef = useRef<string | null>(null);
  const openInstruction = drillOpener.open;
  useEffect(() => {
    if (deepLinkConsumedRef.current || loading) return;
    deepLinkConsumedRef.current = true;
    if (loadFailed) return;

    const params = new URLSearchParams(window.location.search);
    const target = assignments.find((a) => a.assignment_id === params.get('assignment'));
    if (!target) return;

    const intent = params.get('intent');
    if (intent === 'instruction' && target.drill_id) {
      openInstruction(target.assignment_id, assignmentOpenerId(target.assignment_id), (signal) =>
        readAssignmentInstruction(target.assignment_id, signal),
      );
    } else if (intent === 'log' && canBeLogged(target)) {
      focusLogFormForRef.current = target.assignment_id;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoggingAssignmentId(target.assignment_id);
      setLogReps('');
      setLogNotes('');
    }
  }, [loading, loadFailed, assignments, openInstruction]);

  // Lands the athlete in the form the Floor sent them to, once it has drawn.
  useEffect(() => {
    if (!loggingAssignmentId || focusLogFormForRef.current !== loggingAssignmentId) return;
    focusLogFormForRef.current = null;
    document.getElementById(`reps-${loggingAssignmentId}`)?.focus();
  }, [loggingAssignmentId]);

  // What did not load, or did not save. In the new look a log that did not save says so in its own form, beside the
  // Save log that was pressed. With that form put away, behind an opened drill, or gone because the drill can no longer be
  // logged, it stands at the head of the page, where the old look has it: somewhere it is seen, every time.
  const besideTheForm = newLook && errorMessage === LOG_DID_NOT_SAVE && logFailedFor !== null && logFailedFor === loggingAssignmentId
    && !openedAssignment && assignments.some((one) => one.assignment_id === logFailedFor && canBeLogged(one));
  const alert = errorMessage && (
      <div className="alert alert--warning" role="alert">
        <span className="alert-icon" aria-hidden="true">▲</span>
        <div className="alert-body">
          {/* "Failed", alone and in bold, is a word this gym uses about
              rounds, not about a kid's screen. The title now says which
              thing did not happen; the message under it says what is
              still true. */}
          <p className="alert-title">{loadFailed ? 'This screen did not load' : 'That log did not save'}</p>
          <p className="alert-msg">{errorMessage}</p>
        </div>
      </div>
  );

  return (
    <RoleStandaloneView roleLabel="Athlete Workspace" routeLabel="/athlete/progression-intelligence" allowedRoles={['athlete']} showShellHeader={false} room="floor">
      <div {...hang('max-w-5xl mx-auto', s.room)} ref={room}>
        {/* A leather panel behind the heading block: the floor room's photograph
            is brightest right here (the ceiling lamp), and light type straight
            on it could not be read (UI walk U-11). */}
        <div {...hang('mat-leather mb-[var(--s6)] rounded-[var(--r-lg)] p-[var(--s5)]', s.top)} data-testid="progression-header-panel">
          {/* The h1 was already right. Above it sat the capability's register
              name -- "Closed-Loop Progression Intelligence" -- which is what
              this is called in /operations, where the people who build it
              read. On an athlete's own screen it is the night console leaning
              over a kid's shoulder. The register keeps its name; this page
              says what it is. */}
          <p {...hang('t-eyebrow', s.eyebrow)}>Drills</p>
          <h1 className="t-command mt-[var(--s3)]" {...sized('--t-xl')}>My Progression</h1>
          <div {...hang('mt-[var(--s3)]', s.back)}><BackHome /></div>
          <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.intro)}>
            What your coach wants you working on, and somewhere to say when you have done it.
          </p>
        </div>

        {!besideTheForm && alert}

        {loading ? (
          <div {...hang('flex justify-center py-[var(--s7)]', s.waiting)}>
            <span className="working">Loading your progression data...</span>
          </div>
        ) : gaps.length === 0 && assignments.length === 0 ? (
          /* An unread record and an empty one look identical and mean opposite
             things. "No progression gaps assigned" is a claim about the
             athlete's COACH; a read that failed gives no standing to make it,
             so the alert above is left to speak alone. The same distinction
             the loading branch above draws -- see page.test.tsx. */
          loadFailed ? null : (
            <div {...hang('mat-leather rounded-[var(--r-lg)]', s.bag)}>
              <div className="empty">
                <div className="empty-glyph" aria-hidden="true">🥊</div>
                <div className="empty-title">No progression gaps assigned</div>
                <p className="empty-msg mx-auto">Your coaches will identify gaps and assign drills to help you improve</p>
              </div>
            </div>
          )
        ) : (
          <>
          {/* One assignment's drill, opened from the assignment (W-D4B). The
              assignment comes first and stays on screen -- who set it, when it
              is due, how much of it -- so the athlete reads the drill as THIS
              work, not as a library page. The list below is hidden, not
              unmounted, so Back returns to it exactly as it was and nothing
              on it reloads. */}
          {openedAssignment && (
            <div {...hang('space-y-[var(--s4)]', s.opened)}>
              <button type="button" className="btn btn--ghost" onClick={() => drillOpener.close()}>
                Back to your assigned work
              </button>

              <section
                ref={assignmentContextRef}
                tabIndex={-1}
                aria-labelledby="assignment-context-name"
                {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.bag)}
              >
                <p {...hang('t-eyebrow', s.kind)}>Your assignment</p>
                <p
                  id="assignment-context-name"
                  {...hang('mt-[var(--s2)] text-[length:var(--t-md)] font-bold text-[color:var(--bone-100)]', s.drill)}
                >
                  {openedAssignment.drill_display_name || openedAssignment.drill_name}
                </p>
                {/* The coach's own words for this work stay on screen, so the
                    opened view is never emptier than the card it came from. */}
                <p {...hang('mt-[var(--s2)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.says)}>
                  {openedAssignment.drill_display_description || openedAssignment.drill_description}
                </p>
                {openedStep && <StepNotes step={openedStep} />}
                {openedLevel && <p className="t-body mt-[var(--s3)]">Scale: {scaleLevelName(openedLevel)}</p>}
                {openedLevelContact && <p className="t-body mt-[var(--s2)]">Contact: {humanizeContactLevel(openedLevelContact)}</p>}
                <dl {...hang('mt-[var(--s4)] grid grid-cols-2 gap-[var(--s4)] md:grid-cols-3', s.facts)}>
                  {/* Always drawn. The name arrives with the drill read; until
                      it does -- or if that read fails -- the line still says
                      who set the work, in the words every other athlete
                      surface falls back to. */}
                  <div {...hang('', s.fact, true)}>
                    <dt className="t-label">From</dt>
                    <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>
                      {openedDrill?.assignedBy ?? 'Your coach'}
                    </dd>
                  </div>
                  {openedAssignment.due_date && (
                    <div {...hang('', s.fact, true)}>
                      <dt className="t-label">Due</dt>
                      <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>
                        {formatCalendarDay(openedAssignment.due_date)}
                      </dd>
                    </div>
                  )}
                  {openedAssignment.rep_count != null && (
                    <div {...hang('', s.fact, true)}>
                      <dt className="t-label">Reps</dt>
                      <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>{openedAssignment.rep_count}</dd>
                    </div>
                  )}
                  {openedAssignment.duration_minutes != null && (
                    <div {...hang('', s.fact, true)}>
                      <dt className="t-label">Duration</dt>
                      <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>
                        {openedAssignment.duration_minutes} min
                      </dd>
                    </div>
                  )}
                  {openedAssignment.frequency_per_week != null && (
                    <div {...hang('', s.fact, true)}>
                      <dt className="t-label">Frequency</dt>
                      <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>
                        {openedAssignment.frequency_per_week}x/week
                      </dd>
                    </div>
                  )}
                  <div {...hang('', s.fact, true)}>
                    <dt className="t-label">Progress</dt>
                    <dd className="t-data mt-[var(--s2)]" {...sized('--t-md')}>
                      {Math.min(Math.max(openedAssignment.completion_percentage, 0), 100)}% ·{' '}
                      {openedAssignment.status.replaceAll('_', ' ')}
                    </dd>
                  </div>
                </dl>
                <p {...hang('mt-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.says)}>
                  {learningIsNotLogging(openedAssignment.status)}
                </p>
              </section>

              {/* Focus sits on the assignment above, so what the read produced
                  is announced from here rather than by moving focus again. */}
              <div role="status" aria-live="polite" className={newLook ? s.heard : undefined}>
                {drillOpener.loading && <p className="working">Loading the drill…</p>}
                {drillOpener.failed && (
                  <p {...hang('text-[length:var(--t-md)] leading-relaxed text-[color:var(--restricted-ink)]', s.unread, true)}>
                    {DRILL_DID_NOT_LOAD}
                  </p>
                )}
                {openedDrill && openedDrill.state !== 'available' && (
                  <p {...hang('text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.unlinked, true)}>{DRILL_NOTHING_TO_OPEN}</p>
                )}
                {openedDrill?.view && <span className="sr-only">{`${openedDrill.view.name}: the drill is below.`}</span>}
              </div>
              {openedDrill?.view && <DrillDetail view={openedDrill.view} audience="athlete" chosenScale={openedStep?.scale_level ?? openedLevel} setForDrill={openedLevel !== null} />}
            </div>
          )}

          <div className={`${newLook ? s.rows : 'space-y-[var(--s6)]'}${openedAssignment ? ` hidden${newLook ? ` ${s.away}` : ''}` : ''}`}>
            {/* Shown only when there is a gap (lane AS-8, ATH-19), as the
                parent page does: an athlete whose only work is a drill
                assignment has none, and a heading over nothing reads as a
                list that failed to load. */}
            {gaps.length > 0 && (
            <section className={newLook ? s.mending : undefined}>
              <h2 {...hang('t-command mb-[var(--s4)]', s.name, true)} {...sized('--t-lg')}>Identified Gaps</h2>
              {why.athleteId === athleteId && why.sentences === null && (
                <p {...hang('t-body mb-[var(--s4)] text-[color:var(--bone-300)]', s.unlinked, true)} data-testid="gap-why-unreadable">
                  The reasons for these gaps could not be read.
                </p>
              )}
              <div {...hang('grid grid-cols-1 md:grid-cols-2 gap-[var(--s4)]', s.patches)}>
                {gaps.map((gap) => (
                  <div key={gap.gap_id} {...hang('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]', s.patch, true)}>
                    <div {...hang('flex items-start justify-between gap-[var(--s3)] mb-[var(--s4)]', s.torn)}>
                      <div>
                        <h3 {...hang('text-[length:var(--t-md)] font-semibold capitalize text-[color:var(--bone-100)]', s.where)}>{gap.gap_type.replaceAll('_', ' ')}</h3>
                        <p {...hang('mt-[var(--s2)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.says)}>{gap.gap_description}</p>
                      </div>
                      <GapBadge severity={gap.severity} />
                    </div>
                    <div {...hang('flex items-center gap-[var(--s3)]', s.standing)}>
                      <StatusBadge status={gap.status} type="gap" />
                      <span className="t-data" {...sized('--t-md')}>Identified {formatGymDateShort(gap.created_at)}</span>
                    </div>
                    {why.athleteId === athleteId && why.sentences?.[gap.gap_id] && (
                      <div {...hang('mt-[var(--s4)]', s.why)}>
                        <button
                          type="button"
                          className="btn btn--ghost"
                          aria-expanded={openWhy.has(gap.gap_id)}
                          onClick={() => setOpenWhy((current) => {
                            const next = new Set(current);
                            if (next.has(gap.gap_id)) next.delete(gap.gap_id); else next.add(gap.gap_id);
                            return next;
                          })}
                        >
                          Why this gap
                        </button>
                        {openWhy.has(gap.gap_id) && (
                          <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.says)}>
                            {why.sentences[gap.gap_id]}
                          </p>
                        )}
                      </div>
                    )}
                    <RabbitHole anchor={{ anchorType: 'gap_type', anchorKey: gap.gap_type }} className={newLook ? s.deeper : GAP_RABBIT_HOLE_CLASS} />
                    <RabbitHole anchor={{ anchorType: 'severity', anchorKey: gap.severity }} className={newLook ? s.deeper : GAP_RABBIT_HOLE_CLASS} />
                  </div>
                ))}
              </div>
            </section>
            )}

            <section className={newLook ? s.drills : undefined}>
              <h2 {...hang('t-command mb-[var(--s4)]', s.name, true)} {...sized('--t-lg')}>Drill Assignments</h2>
              {assignments.length === 0 ? (
                /* Same rule one level down: the gaps read can succeed while
                   the assignments read fails, and "No drills assigned yet"
                   would then be the network talking about the coach. */
                loadFailed ? null : (
                  <div {...hang('mat-leather rounded-[var(--r-lg)]', s.bag)}>
                    <div className="empty" style={{ padding: 'var(--s6) var(--s5)' }}>
                      <p className="empty-msg mx-auto">No drills assigned yet</p>
                    </div>
                  </div>
                )
              ) : (
                <div {...hang('space-y-[var(--s4)]', s.row)}>
                  {orderAssignedWork(assignments, workouts).map((row) => {
                    if (row.kind === 'workout') {
                      return (
                        <div key={row.key} {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.workout)} data-testid="issued-workout">
                          <p {...hang('t-eyebrow', s.kind)}>Workout</p>
                          <h3 {...hang('mt-[var(--s2)] text-[length:var(--t-lg)] font-bold text-[color:var(--bone-100)]', s.drill)}>
                            {row.workout.template_name}
                          </h3>
                          <p {...hang('t-muted mt-[var(--s2)]', s.says)}>
                            {row.workout.issued_by_name ? `From: ${row.workout.issued_by_name} · ` : ''}
                            {formatGymDateShort(row.workout.issued_at)} · {row.stepCount === 1 ? '1 step' : `${row.stepCount} steps`}, in this order
                          </p>
                        </div>
                      );
                    }
                    if (row.kind === 'block') {
                      return (
                        <h4 key={row.key} {...hang('t-label ml-[var(--s4)]', s.block, true)}>
                          {row.block.replace(/_/g, ' ')}
                        </h4>
                      );
                    }
                    const { assignment, step } = row;
                    // Inside a workout the drill sits under the workout and its
                    // block, so its heading is one level further down.
                    const DrillHeading = step ? 'h5' : 'h3';
                    const gap = getGapForAssignment(assignment.assignment_id);
                    const assignmentCompletions = getCompletionsForAssignment(assignment.assignment_id);
                    const progressPercent = assignment.completion_percentage;
                    const isLogging = loggingAssignmentId === assignment.assignment_id;

                    return (
                      <div
                        key={assignment.assignment_id}
                        {...(step
                          ? hang('mat-leather ml-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s5)]', `${s.bag} ${s.step}`)
                          : hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', `${s.bag} ${s.loose}`))}
                        data-bag={newLook || undefined}
                      >
                        <div {...hang('flex items-start justify-between gap-[var(--s4)] mb-[var(--s4)]', s.face)}>
                          <div className="min-w-0 flex-1">
                            {step && <p className="t-label">Step {step.ordinal}</p>}
                            <DrillHeading {...hang('text-[length:var(--t-md)] font-bold text-[color:var(--bone-100)]', s.drill)}>
                              {assignment.drill_display_name || assignment.drill_name}
                            </DrillHeading>
                            <p {...hang('mt-[var(--s2)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]', s.says)}>
                              {assignment.drill_display_description || assignment.drill_description}
                            </p>
                            {gap && (
                              <p className="t-muted mt-[var(--s3)]">
                                Assigned for:{' '}
                                <span className="font-medium text-[color:var(--bone-200)]">{gap.gap_type.replaceAll('_', ' ')}</span>
                              </p>
                            )}
                            {assignment.assigned_by_name && (
                              <p className="t-muted mt-[var(--s2)]">
                                Assigned by:{' '}
                                <span className="font-medium text-[color:var(--bone-200)]">{assignment.assigned_by_name}</span>
                              </p>
                            )}
                            {step && <StepNotes step={step} />}
                            {!step && assignment.demand_level && <p className="t-body mt-[var(--s3)]">Scale: {scaleLevelName(assignment.demand_level)}</p>}
                            {/* Learning, kept apart from doing: this opens the
                                drill's instruction and writes nothing. Log
                                completion, below, is the only thing on this
                                card that records work. */}
                            {assignment.drill_id && (
                              <button
                                type="button"
                                id={assignmentOpenerId(assignment.assignment_id)}
                                className="btn btn--ghost mt-[var(--s3)]"
                                aria-label={`Open drill: ${assignment.drill_display_name || assignment.drill_name}`}
                                onClick={() => openAssignmentDrill(assignment)}
                              >
                                Open drill
                              </button>
                            )}
                          </div>
                          <div {...hang('text-right', s.stands)}>
                            <StatusBadge status={assignment.status} type="assignment" />
                            <p className="t-label mt-[var(--s3)]">{assignment.drill_difficulty.replaceAll('_', ' ')}</p>
                          </div>
                        </div>

                        <div {...hang('grid grid-cols-2 md:grid-cols-4 gap-[var(--s4)] mb-[var(--s4)]', s.facts)}>
                          {assignment.rep_count != null && (
                            <div {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.fact, true)}>
                              <p className="t-label">Reps</p>
                              <p className="t-data mt-[var(--s2)]" {...sized('--t-md')}>{assignment.rep_count}</p>
                            </div>
                          )}
                          {assignment.duration_minutes != null && (
                            <div {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.fact, true)}>
                              <p className="t-label">Duration</p>
                              <p className="t-data mt-[var(--s2)]" {...sized('--t-md')}>{assignment.duration_minutes} min</p>
                            </div>
                          )}
                          {assignment.frequency_per_week != null && (
                            <div {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.fact, true)}>
                              <p className="t-label">Frequency</p>
                              <p className="t-data mt-[var(--s2)]" {...sized('--t-md')}>{assignment.frequency_per_week}x/week</p>
                            </div>
                          )}
                          {assignment.due_date && (
                            <div {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.fact, true)}>
                              <p className="t-label">Due Date</p>
                              <p className="t-data mt-[var(--s2)]" {...sized('--t-md')}>{formatCalendarDay(assignment.due_date)}</p>
                            </div>
                          )}
                        </div>

                        {newLook ? <WoundTape percent={progressPercent} /> : (
                        <div className="mb-[var(--s4)] flex items-center gap-[var(--s5)]">
                          <CompletionGauge percent={Math.min(progressPercent, 100)} />
                        </div>
                        )}

                        {/* Log completion form */}
                        {canBeLogged(assignment) && (
                          <div {...hang('mb-[var(--s4)]', s.log)}>
                            {!isLogging ? (
                              <button
                                type="button"
                                className="btn"
                                onClick={() => {
                                  setLoggingAssignmentId(assignment.assignment_id);
                                  setLogReps('');
                                  setLogNotes('');
                                  // An empty box: "What you typed is still in the box" does not stand beside it.
                                  setLogFailedFor(null);
                                }}
                              >
                                Log completion
                              </button>
                            ) : (
                              <div {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)] space-y-[var(--s3)]', s.slip, true)}>
                                <div className="field">
                                  <label className="t-label" htmlFor={`reps-${assignment.assignment_id}`}>Reps completed (optional)</label>
                                  <input
                                    id={`reps-${assignment.assignment_id}`}
                                    type="number"
                                    min={0}
                                    className="input"
                                    value={logReps}
                                    onChange={(e) => setLogReps(e.target.value)}
                                  />
                                </div>
                                <div className="field">
                                  <label className="t-label" htmlFor={`notes-${assignment.assignment_id}`}>Notes (optional)</label>
                                  <textarea
                                    id={`notes-${assignment.assignment_id}`}
                                    className="textarea"
                                    rows={2}
                                    value={logNotes}
                                    onChange={(e) => setLogNotes(e.target.value)}
                                    placeholder="How it felt, what you focused on…"
                                  />
                                </div>
                                {besideTheForm && alert}
                                <div {...hang('flex gap-[var(--s2)]', s.press)}>
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={logBusy}
                                    onClick={() => void handleLogCompletion(assignment.assignment_id)}
                                  >
                                    {logBusy ? 'Saving…' : 'Save log'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn--ghost"
                                    disabled={logBusy}
                                    onClick={() => setLoggingAssignmentId(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {logsUnread.has(assignment.assignment_id) || logsHistoryUnread.has(assignment.assignment_id) ? (
                          /* A saved log the screen has not read back (24E-F6). It speaks for this
                             drill alone, and instead of the history sentence below it, which would
                             be the same doubt said a second way. */
                          <div role="status" data-testid="log-not-read-back" {...hang('mb-[var(--s4)] space-y-[var(--s3)]', s.unlinked, true)}>
                            <p className="t-body text-[color:var(--bone-300)]">
                              {logsUnread.has(assignment.assignment_id) ? LOG_SAVED_NOT_READ : LOG_SAVED_HISTORY_NOT_READ}
                            </p>
                            <button
                              type="button"
                              className="btn btn--ghost"
                              disabled={retryingRead}
                              onClick={() => {
                                setRetryingRead(true);
                                rereadNow();
                              }}
                            >
                              Try again
                            </button>
                          </div>
                        ) : historyUnread.has(assignment.assignment_id) ? (
                          <p {...hang('t-body text-[color:var(--bone-300)]', s.unlinked, true)} data-testid="history-unreadable">
                            {HISTORY_DID_NOT_LOAD}
                          </p>
                        ) : null}

                        {assignmentCompletions.length > 0 && (
                          <div {...hang('border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]', s.history, true)}>
                            <p {...hang('t-label mb-[var(--s4)]', s.head)}>Completion History</p>
                            <div {...hang('space-y-[var(--s3)]', s.times)}>
                              {assignmentCompletions
                                .toSorted((a, b) => new Date(b.completed_at).getTime() - new Date(a.completed_at).getTime())
                                .map((completion) => (
                                  <div key={completion.completion_id} {...hang('mat-leather--raised flex items-start gap-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]', s.time)}>
                                    <div className="flex-1">
                                      <div {...hang('flex items-center gap-[var(--s3)]', s.standing)}>
                                        <span className="t-data" {...sized('--t-md')}>
                                          {formatGymDateShort(completion.completed_at)}
                                        </span>
                                        <StatusBadge status={completion.verification_status} type="completion" />
                                      </div>
                                      <p className="t-muted mt-[var(--s2)]">
                                        {completion.reps_completed != null ? `Completed ${completion.reps_completed} reps` : 'Reps not given'}
                                      </p>
                                      {completion.notes && (
                                        <p {...hang('mt-[var(--s3)] text-[length:var(--t-md)] italic text-[color:var(--bone-300)]', s.hand)}>&ldquo;{completion.notes}&rdquo;</p>
                                      )}
                                      {completion.verified_at && completion.verification_status === 'verified' && (
                                        <p className="mt-[var(--s2)] text-[length:var(--t-md)] font-medium text-[color:var(--cleared-ink)]">
                                          ✓ Verified on {formatGymDateShort(completion.verified_at)}
                                        </p>
                                      )}
                                      {completion.verified_at && completion.verification_status === 'disputed' && (
                                        <p className="mt-[var(--s2)] text-[length:var(--t-md)] font-medium">
                                          ▲ Disputed on {formatGymDateShort(completion.verified_at)}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {assignments.length > 0 && logsUnread.size > 0 && (
              <p {...hang('t-body text-[color:var(--bone-300)]', s.unlinked, true)} role="status" data-testid="totals-not-read-back">{TOTALS_NOT_READ}</p>
            )}
            {assignments.length > 0 && (
              <section {...hang('grid grid-cols-1 md:grid-cols-3 gap-[var(--s4)]', s.totals)}>
                <div {...hang('stat', s.total)}>
                  <p {...hang('stat-label', s.counted)}>Total Gaps</p>
                  <p {...hang('stat-val', s.count)}>{gaps.length}</p>
                </div>
                <div {...hang('stat', s.total)}>
                  <p {...hang('stat-label', s.counted)}>Active Drills</p>
                  <p {...hang('stat-val', s.count)}>
                    {assignments.filter((a) => a.status === 'in_progress' || a.status === 'assigned').length}
                  </p>
                </div>
                <div {...hang('stat', s.total)}>
                  <p {...hang('stat-label', s.counted)}>Completed</p>
                  <p {...hang('stat-val', s.count)}>
                    {assignments.filter((a) => a.status === 'completed').length}
                  </p>
                </div>
              </section>
            )}
          </div>
          </>
        )}

        <div className={openedAssignment ? 'hidden' : undefined}>
          <SkillProgressionPath reloadToken={reloadToken} hang={hang} sized={sized} />
        </div>
      </div>
    </RoleStandaloneView>
  );
}
