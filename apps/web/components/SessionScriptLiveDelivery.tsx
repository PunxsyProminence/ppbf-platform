'use client';

import { useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { apiBase } from '@/lib/apiBase';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import {
  AI_DRAFT_MARK,
  DRAFT_NOT_CHECKED,
  blockCoachingLines,
  blockNeedsDrillText,
  holdsUnsetMinutes,
  stepMinutesWords,
} from '@/src/lib/sessionScriptWords';
import CoachLiveTiles, { type PainTileRead } from '@/components/CoachLiveTiles';
import RoundTimerControls from '@/components/RoundTimerControls';
import CoachInstructionPanel from '@/components/drills/CoachInstructionPanel';
import { readReferenceInstruction } from '@/components/drills/drillInstructionRead';
import { useDrillOpener } from '@/components/drills/useDrillOpener';
import { useLinkedDrillText } from '@/components/drills/useLinkedDrillText';
import { BlockKindIcon, blockKindWord } from '@/components/blockKindIcons';
import SessionRunPresence from '@/components/SessionRunPresence';
import SessionRunClass, { goneWords, unknownOffPage, unknownOutcomeWords } from '@/components/SessionRunClass';
import SessionNoShows from '@/components/SessionNoShows';
import InterventionStartFields, { gymDateTimeBox, startAfter, type InterventionStart } from '@/components/InterventionStartFields';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import SessionContactLevels, {
  NO_CHOICES,
  PRESENT_NOT_SHOWN,
  contactLevelsBody,
  notShownWords,
  sentLevels,
  sentSparringMember,
  settledLevelsOf,
  type ContactLevelChoices,
  type MarkedHere,
  type SettledContactLevels,
} from '@/components/SessionContactLevels';
import {
  keepSave,
  msSinceIfSure,
  prepareSaveQueue,
  readSaveQueue,
  saveQueueAccountConfirmed,
  saveQueueAccountId,
  saveQueueAccountInDoubt,
  saveQueueGeneration,
  saveQueueHoldsAccount,
  subscribeSaveQueue,
  type KeptSave,
} from '@/src/lib/saveQueue';
import { advanceBody, RUN_MOVED_ELSEWHERE } from '@/src/lib/sessionRunMove';
import {
  FINISH_NOTE_FIELDS,
  finishNotesFor,
  forgetFinishNotes,
  keepFinishNotes,
  subscribeFinishNotes,
  updateFinishNotes,
  type FinishNoteField,
  type FinishNotes,
  type KeptFinishNotes,
  type OlderFinishNotes,
} from '@/src/lib/finishNotesKept';
import type { LiveSessionScriptRun, SessionScriptRunRow } from '@/src/server/pilot/sessionScriptRuns';
import type { SessionScriptBlockRow, SessionScriptWithDetail } from '@/src/server/pilot/sessionScripts';
import type { GymTvListItem } from '@/src/server/pilot/gymTvs';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';

// The live surface of a session script run: one coach, one room, one row in
// pilot.session_script_runs. This component renders and moves that row through
// the EXISTING run routes and holds no state machine of its own -- every
// transition is a PATCH naming an action, and whatever run the server returns
// is the truth the screen shows next.
//
// THE SERVER OWNS THE CLOCK. elapsed_seconds arrives computed; between
// responses the browser ticks a smooth display forward from the last
// server-stamped value, and that ticking is presentation only -- it is never
// written back, never persisted, and every server response resets it.

// The most block ids the finish route takes in one finish (runs/[runId]/route.ts BLOCKS_DONE_MAX).
const BLOCKS_DONE_MAX = 200;

// LIVESESS-1 PR a: the End session notes, by the name the finish sends them under.
const NO_NOTES: FinishNotes = { deviation_note: '', what_worked: '', what_did_not: '' };
const NOTE_LABELS: Record<FinishNoteField, string> = {
  deviation_note: 'Deviation from the plan',
  what_worked: 'What worked',
  what_did_not: 'What did not',
};
// Said when kept notes come back to a field the coach has typed new text in (OVERWATCH GO on #2705,
// point 1): the new text is never overwritten. Wording PROPOSED, Overwatch's to change.
export const OLDER_NOTES_WORDS =
  'Notes from an End session that was not saved came back. You had typed new notes since, so your new text stays in the form and the older text is below. The older text is not saved: copy into the form what you want to keep.';
// Said when this console takes another live run over in place while notes were typed for the earlier
// one (CLASSRUN-1, A-F2; App Overwatch's ruling in the wave 3 brief, words accepted on #2719): they move
// here, out of the form, and are not sent with this session.
export const EARLIER_SESSION_NOTES_WORDS =
  'Notes you typed for the earlier session on this screen. They are not sent with this session: copy into the form what you want to keep, or clear them.';
// Said while older notes are held for this run and the page checks again who is signed in (CLASSLINE-1,
// 33B-F1; words from OVERWATCH: GO on #2735): none of their words and no earlier class until it is
// confirmed. A different account does not get them back: the drop clears them.
export const OLDER_NOTES_HELD_WORDS = 'Earlier notes are kept. They show again once the page has checked it is still you.';
// The page's list, when the console had gone by the time End session was refused for someone the
// levels list had not shown, and the notes were kept (LIVESESS-1 PR a).
export const NOTES_KEPT_OFF_PAGE =
  'This tap did not end the session: someone marked here was not on its contact level list. Nothing was recorded; your notes are back in the End session form on the class screen. Open it to set their level and end the session again.';

// Said when the tablet wakes and the server no longer has this session live, while something typed
// or kept here would be lost if the console went (LIVECLASS-1; words from OVERWATCH on #2783, comment
// 7700062790). The server takes nothing more for an ended session, so nothing here is sent.
export const RUN_NOT_LIVE = 'This session is no longer live on the server.';
export const RUN_NOT_LIVE_TYPED =
  'This session is no longer live on the server, so what you typed cannot be saved here. Copy what you need, then close this screen.';
export const RUN_NOT_LIVE_TAPS = 'This session is no longer live on the server. Taps kept on this tablet are still being sent.';
export const RUN_NOT_LIVE_CLOSE_UNREAD = 'The server could not be reached, so this screen stays. Try again in a moment.';
// Said while a finish is in hand: the finish fields do not take typing (words from OVERWATCH GO on #2783).
export const FINISH_FIELDS_LOCKED = 'The fields above are locked until this is answered.';
// Said when this run's list of logged interventions could not be read (LIVECLASS-1, PROPOSED words).
export const RUN_LOGS_UNREAD =
  'The list of interventions logged in this class could not be read. Something may already be logged.';

/** Older text joined to what a field already holds as older text, once. */
function withOlder(existing: string | undefined, text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return existing ?? '';
  if (!existing) return trimmed;
  return existing.split('\n\n').includes(trimmed) ? existing : `${existing}\n\n${trimmed}`;
}
type Block = SessionScriptBlockRow;

// Mirror of the browse page's markers, so a block reads the same on the floor
// as it did in the plan. Kinds not listed render without a marker.
const NOTABLE_KINDS: Record<string, string> = {
  drill_round: 'Drill',
  reset_minute: 'Reset',
  teaching_minute: 'Teaching',
  conditioning: 'Conditioning',
  reflection: 'Reflection',
};

// The intervention-execution link. pilot.intervention_executions.session_run_id
// (pilot_intervention_executions_session_run_fk) already ties an execution to the
// run that was live when it started -- this is the ONLY surface that sets it,
// because "in progress" is a fact this screen already holds and nowhere else does.
interface InterventionAthleteOption {
  athlete_id: string;
  full_name: string;
}

interface InterventionProtocolOption {
  protocol_id: string;
  title: string;
  version: number;
  athlete_id: string | null;
  status: string;
}

interface LoggedIntervention {
  execution_id: string;
  /** The run it was logged against: a run taken over in place lists only its own (CLASSRUN-1). */
  run_id: string;
  athlete_name: string;
  protocol_title: string;
  created_at: string;
}

// "On the floor" was here, and it was not presence.
//
// It listed every athlete whose id came back from
// /api/pilot/coach/readiness-board, and called them "athletes with a fresh
// check-in" in five places. The readiness board reads pilot.readiness, and
// every row in pilot.readiness was TYPED BY STAFF DURING INTAKE REVIEW --
// method 'staff_entered_intake' or 'UNKNOWN', nothing else exists. See
// readinessProvenance.ts and docs/capabilities/READINESS_PROVENANCE_FACTS.md.
//
// So a staff member forming a judgement about an athlete at a desk, possibly
// days before the session, put that athlete on a coach's screen under the
// heading "On the floor". Nobody arrived, nobody checked in, and nothing was
// observed. A coach running a live session read it as who was in the room.
//
// THERE IS NO AUTHORIZED PRESENCE SOURCE TO SWAP IN. Athlete self check-ins
// live in pilot.athlete_check_ins, and that route is SELF ONLY by design:
// app/api/pilot/athlete/check-in/route.ts:19-21 says "coach/admin views of
// arrivals are a later, separate read surface". Reaching for it here would be
// the same substitution with a better-looking source. Attendance is the
// coach/terminal register the passbook counts, which is not this either.
//
// The panel is therefore removed rather than repointed.
//
// WHO WAS IN THE ROOM IS NOW RECORDED BY THE COACH (audit finding F-067), not
// inferred from any other table: SessionRunPresence lists the gym's athletes
// and the delivering coach taps each one who is here. That is its own record
// (sessionRunAthletes.ts on the server), session detail and not attendance (CT-13); it
// touches no athlete's own check-in. On a session tied to a class (D4, OD-2026-10-21-002) the
// same tap also writes that class's register (sessionRunClass.ts), which is attendance.
//
// athletes_present stays what it was: a COUNT the coach states at finish. It
// starts from the number marked here, until the coach types in it; what the
// coach leaves in the box is what is saved. Nobody marked leaves it empty, so
// an empty room is never recorded that nobody counted.

function formatElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  return `${hours > 0 ? `${hours}:` : ''}${mm}:${String(rest).padStart(2, '0')}`;
}

// Refusal codes in words for a coach mid-class; a code or a status number is
// never shown (UXB-09). The words live in src/lib/serverRefusalWords.ts.
function describeRunError(code: unknown, status?: number): string {
  return refusalWords({ error: code, status });
}

// WHAT A WRITE'S ANSWER PROVES (ChatGPT pilot audit 2026-10-17, item 1). A refusal (4xx)
// changed nothing, and a 2xx carrying the object is the server's word. Anything else -- the
// request threw, the server failed (5xx), or a yes came back without the object -- proves
// nothing either way: the write may already be committed. So the screen asks the server what
// it now holds and says that, rather than claiming "not logged" or "nothing changed" and
// inviting a repeat that could log the same thing twice. All wording PROPOSED (lane L40).
const RUN_NOT_SAVED = 'No clear answer came back, and the server shows it was not saved. Try again.';
const RUN_UNCHECKED = 'No clear answer came back and the server could not be checked. Reload the page before trying again.';
const RUN_END_UNKNOWN = 'No clear answer came back, and the server does not show how this session ended. Reload the page before trying again.';
const LOG_SAVED = 'No clear answer came back, but the server shows the intervention was logged.';
// With the request key below, a retry of the same tap is answered with the record the first send
// wrote if that write lands late, so "try again" cannot log it twice (finding F-135). Accepted
// by Overwatch for lane L55.
const LOG_NOT_SAVED = 'No clear answer came back, and the server does not show the intervention yet. Try again -- it will not be logged twice.';
const LOG_UNCHECKED = 'No clear answer came back and the server could not be checked. Check The Work before logging it again.';
// The ledger already holds this tap's key with answers other than, or perhaps other than, this tap's
// (SHADOW-LEDGER-1, PROPOSED words). Both are named: another pair may be on screen by now.
// The page's own list can outlive the panel on a shared screen, so there the athlete is not named.
const alreadyLogged = (protocolTitle: string, athleteName: string | null) => `"${protocolTitle}" was already logged for ${athleteName ?? 'the same athlete'} in this session, so nothing new was logged. `
  + 'Check its setting and start time on The Work, and correct them if they are wrong. Its decision cannot be changed.';

/** What the ledger's answer says about a start; a field left out (an older server) says nothing. */
interface HeldStart {
  trained_task_context_key?: string | null;
  actual_start?: string | null;
  decision_id?: string | null;
}

/** True when the record found under a tap's key lacks something that tap said. */
function answersMissing(held: HeldStart, answers: InterventionStart): boolean {
  return (answers.setting !== '' && held.trained_task_context_key !== undefined && held.trained_task_context_key !== answers.setting)
    || (answers.decisionId !== '' && held.decision_id !== undefined && held.decision_id !== answers.decisionId)
    || (answers.when === 'now' && held.actual_start === null)
    || (answers.when === 'earlier' && held.actual_start !== undefined && gymDateTimeBox(held.actual_start) !== answers.earlier);
}
// The server's refusals of a start time, in words for a coach.
const LOG_REFUSALS: Readonly<Record<string, string>> = {
  'started_ms_ago puts the start before this live session began.':
    'The intervention was not logged: "Now" fell before this session began. Log it again, or choose "Not answered" for when it started.',
};
const LOG_ACCOUNT_CHANGED = 'The intervention was not logged: the sign-in on this page changed. Log it again.';
const LOG_BEFORE_KNOWN = 'A log made before this page knew who was signed in may not have been saved. Check The Work before logging it again.';
const LOG_NOT_YOURS = 'The intervention was not logged: another account had already logged it in this session. Log it again to record yours too.';
const START_UNANSWERED: InterventionStart = { setting: '', when: '', earlier: '', decisionId: '' };
/** A "Now" whose time this page could not vouch for (msSinceIfSure): the log is saved, its start is not. */
const SAVED_WITHOUT_START = 'The intervention was saved without a start time. You can add it on The Work.';

/** What the coach said about the start, as the route takes it. "Now" is the tap, `msAgo` before this
 * send; null when that cannot be vouched for, which stores no start. */
function startBody(answers: InterventionStart, msAgo: number | null): Record<string, unknown> {
  return {
    ...(answers.setting ? { trained_task_context_key: answers.setting } : {}),
    ...(answers.decisionId ? { decision_id: answers.decisionId } : {}),
    ...(answers.when === 'now' ? { started_ms_ago: msAgo } : {}),
    ...(answers.when === 'earlier' ? { actual_start: answers.earlier } : {}),
  };
}
const RUN_OUT_OF_DATE = 'The session shown was out of date and has been reloaded from the server.';
export const RUN_GONE = 'This session is no longer live on the server. Nothing further can be recorded through this screen.';

/** True only for a refusal: the server answered and wrote nothing. */
function isRefusal(status: number): boolean {
  return status >= 400 && status < 500;
}

/** What the live run shows about the run action that was asked, or null when it does not show it. */
function savedRunWords(body: Record<string, unknown>, live: LiveSessionScriptRun, blocks: readonly Block[]): string | null {
  switch (body.action) {
    case 'pause':
      return live.is_paused ? 'the session is paused' : null;
    case 'resume':
      return live.is_paused ? null : 'the session is running';
    case 'advance': {
      if (live.current_block_id !== body.to_block_id) return null;
      const label = blocks.find((item) => item.block_id === body.to_block_id)?.block_label;
      return label ? `the session is on ${label}` : 'the session is on the block you picked';
    }
    case 'show_on_wall':
      if (live.show_on_wall !== body.show) return null;
      // Lane U2-6a: the switch allows a TV; it does not put the session on one.
      return live.show_on_wall ? 'the session is allowed on a TV' : 'the session is not allowed on a TV';
    default:
      return null;
  }
}

// A kept run action's refusals that the server gives only after looking up the action's request key
// and finding it unrecorded (keyedSessionScriptRunAction): the action never landed. Any other refusal
// of a resend leaves it not known. Decided by the key alone, never by the run's state matching what
// was asked, which another tab or device making the same change would also produce (OVERWATCH
// 7170099938, Codex P2 4698738015 on #2178).
// End session refused for a member the levels list did not show (FLOOR-1) is refused inside the
// transaction that would record the key, so it never landed either.
const RUN_REFUSED_AFTER_KEY = new Set(['SESSION_RUN_NOT_LIVE', 'SESSION_RUN_HAS_NO_SCRIPT', 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT', PRESENT_NOT_SHOWN, RUN_MOVED_ELSEWHERE]);

/** Nothing kept is waiting on this page (saved, refused, or dropped at a sign-out). */
function queueIdle(): boolean {
  const state = readSaveQueue();
  return state.waiting.length === 0 && state.checking === 0;
}

type PendingRun = Partial<Pick<LiveSessionScriptRun, 'is_paused' | 'show_on_wall' | 'current_block_id'>>;
/** An intervention execution of this run as the ledger lists it (the fields a landed check reads). */
type RunExecution = HeldStart & {
  execution_id: string;
  created_at: string;
  recorded_by_account_id?: string;
  /** Who made the lineage's first record, whoever corrected it since. */
  started_by_account_id?: string;
  version?: number;
  /** The key that started the record's lineage: a kept log's landed check matches by it. */
  request_key?: string | null;
};
/** Whose log a record is. A correction is recorded by its corrector, so an answer that does not say who
 * started it (a server older than this page) says it only while the record is uncorrected. */
function startedBy(item: { started_by_account_id?: unknown; recorded_by_account_id?: unknown; version?: unknown } | undefined): string | null {
  const by = item?.started_by_account_id ?? (item?.version === 1 ? item.recorded_by_account_id : null);
  return typeof by === 'string' ? by : null;
}
/** A ledger that names no request keys (a server older than this page): which log is this tap's cannot be told by key. */
function namesNoKeys(items: readonly RunExecution[]): boolean {
  return items.length > 0 && items.every((item) => item.request_key === undefined);
}
/** One kept run action not yet answered: what it asks, and whether it ends the session. */
type AskedRun = { save: object; asked: PendingRun; finish: boolean; runId: string };

/** The part of the run a run action asks for, or null (a finish). */
function askedByRunAction(body: Record<string, unknown>): PendingRun | null {
  switch (body.action) {
    case 'pause':
      return { is_paused: true };
    case 'resume':
      return { is_paused: false };
    case 'advance':
      return typeof body.to_block_id === 'string' ? { current_block_id: body.to_block_id } : null;
    case 'show_on_wall':
      return { show_on_wall: body.show === true };
    default:
      return null;
  }
}

/**
 * What the waiting and failed lines call a run action (W4 item 7, OQ-3): the control's own words.
 * Words PROPOSED (UI not tied down, OD-2026-10-02-004).
 */
export function runActionLabel(body: Record<string, unknown>, blocks: readonly Block[]): string {
  switch (body.action) {
    case 'pause':
      return 'Pause session';
    case 'resume':
      return 'Resume session';
    case 'advance': {
      const label = blocks.find((item) => item.block_id === body.to_block_id)?.block_label;
      return label ? `Move to ${label}` : 'Move to the block you picked';
    }
    case 'show_on_wall':
      return body.show ? 'Allow on a TV: on' : 'Allow on a TV: off';
    case 'finish':
      return body.run_state === 'abandoned' ? 'Record as abandoned' : 'Record as completed';
    default:
      return 'Session change';
  }
}

/** The settled run handed back: only what the page reads from it, which both the PATCH answer
 *  and the finished-sessions read carry. `levels`: what a finish sent with contact levels answered
 *  (lane SP14), with the names of the members marked here when it was sent; absent otherwise. */
export type SettledRunSummary = Pick<SessionScriptRunRow, 'run_id' | 'script_id' | 'run_state'> & {
  readonly levels?: SettledContactLevels;
};

interface SessionScriptLiveDeliveryProps {
  readonly initialRun: LiveSessionScriptRun;
  /**
   * The run settled (completed or abandoned) -- the server's settled row. `current` is false when
   * that run is not the one this console is on now (a kept finish for the run it had before taking
   * another over in place), said at once rather than after its onRunChange effect (lane SP14).
   */
  readonly onSettled: (run: SettledRunSummary, current: boolean) => void;
  /** The run is no longer live server-side and no live run replaced it. */
  readonly onRunGone: (message: string) => void;
  /**
   * Bumped by the screen when Gym TVs sends, takes off or disconnects a TV, so the TV status line
   * reads the TVs again (lane U2-6a, Overwatch Q10 = A: no timer).
   */
  readonly tvStatusRefresh?: number;
  /**
   * Told the run this screen now holds, after every server answer that changes it (lane U2-6a),
   * so a panel beside the console -- Gym TVs on the class screen -- never works from an older
   * copy of the switch or of which run is live.
   */
  readonly onRunChange?: (run: LiveSessionScriptRun) => void;
  /**
   * The screen's pain read, for the top row's pain tile (lane U2-6b-2): the class screen's one
   * read, which its pain list also draws. Without it the tile reads the feed itself.
   */
  readonly painFeed?: PainTileRead;
}

/** One read of the gym's TVs, as the TV status line holds it (lane U2-6a). */
export type TvStatusRead =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | {
      readonly state: 'loaded';
      readonly tvs: readonly Pick<GymTvListItem, 'tv_name' | 'status' | 'current_run_id'>[];
      readonly readAt: number;
    };

/**
 * Where this session is, said only as far as the TV read can know it (Overwatch's 6a ruling, with
 * its Q1 correction: "TV status not checked" for ANY role whenever the read is refused or fails,
 * and until it has answered). "ON" only when a paired TV's current_run_id is this run.
 */
export function tvStatusLine(read: TvStatusRead, runId: string): { readonly on: boolean; readonly text: string } {
  if (read.state !== 'loaded') return { on: false, text: 'TV status not checked' };
  const paired = read.tvs.filter((tv) => tv.status === 'paired');
  const showing = paired.filter((tv) => tv.current_run_id === runId).map((tv) => tv.tv_name);
  if (showing.length > 0) return { on: true, text: `ON ${showing.join(', ')}` };
  if (paired.length === 0) return { on: false, text: 'No TV paired' };
  return { on: false, text: 'Not on a TV' };
}

export default function SessionScriptLiveDelivery({
  initialRun,
  onSettled,
  onRunGone,
  tvStatusRefresh = 0,
  onRunChange,
  painFeed,
}: SessionScriptLiveDeliveryProps) {
  const [run, setRun] = useState<LiveSessionScriptRun>(initialRun);
  // A plain session (issue #1523) has no plan: no blocks to show or move between. Everything
  // else -- the clock, pause, the TV switch, logging an intervention, finishing -- is the same.
  // The run on screen decides: a run taken over in place brings its own plan, or none (CLASSRUN-1, A-F1).
  const isPlain = run.script_id === null;
  // The displayed clock. Seeded from the server's elapsed_seconds and RESET to
  // the server's value on every response. Between responses it is worked out from
  // that value and the moment it arrived, by the device's clock (LIVECLASS-1): timers
  // stop while a tablet sleeps, so counting ticks fell behind, and performance.now()
  // stops during sleep on some systems. Presentation only -- it is never sent
  // anywhere, never persisted. It never shows less than the server's value.
  const [displaySeconds, setDisplaySeconds] = useState(initialRun.elapsed_seconds);
  // `at` is null until the console has mounted (no clock read during render).
  const clockBase = useRef<{ seconds: number; at: number | null }>({ seconds: initialRun.elapsed_seconds, at: null });
  const clockNow = useCallback(() => {
    const base = clockBase.current;
    if (base.at === null) base.at = Date.now();
    return base.seconds + Math.max(0, Math.floor((Date.now() - base.at) / 1000));
  }, []);
  // LIVECLASS-1 (OVERWATCH GO on #2783, answer 2): a wake read found this run no longer live while
  // something here would be lost. The console stays and the clock stops at the last server reading.
  const [notLiveFor, setNotLiveForState] = useState<string | null>(null);
  const notLiveNow = useRef<string | null>(null);
  // The End session panel: open or not. Declared here because the not-live state opens it.
  const [settleOpen, setSettleOpen] = useState(false);
  // "Close this screen": its read, or a read that failed. Each time the line comes or goes it starts over.
  const [closeState, setCloseState] = useState<'idle' | 'reading' | 'unread'>('idle');
  const setNotLiveFor = useCallback((runId: string | null) => {
    notLiveNow.current = runId;
    setNotLiveForState(runId);
    setCloseState('idle');
  }, []);
  // Whether the finish form holds typing (set each render, below): the not-live state keeps it on screen.
  const holdsTypingNow = useRef(false);

  // The run this console is on now, set with it (a run taken over in place changes it): a kept
  // finish's answer for the run it had before is not this run settling (SP-14).
  const runIdNow = useRef(initialRun.run_id);
  // How many server answers this console has applied. A read that started before a later answer
  // landed is older than what the screen shows, and is dropped (WEEKONE-1 PR c).
  const serverAnswers = useRef(0);
  const applyServerRun = useCallback((next: LiveSessionScriptRun) => {
    serverAnswers.current += 1;
    runIdNow.current = next.run_id;
    clockBase.current = { seconds: next.elapsed_seconds, at: Date.now() };
    setRun(next);
    setDisplaySeconds(next.elapsed_seconds);
    setNotLiveFor(null);
  }, [setNotLiveFor]);

  useEffect(() => {
    onRunChange?.(run);
  }, [run, onRunChange]);

  // WHERE THE SESSION IS ON THE TVS (lane U2-6a). Read when the console opens, after the switch
  // changes, and when the screen says Gym TVs acted (tvStatusRefresh). No timer (Q10 = A); the
  // line says when it was read. The newest read wins; a late answer to an older one is dropped.
  const [tvRead, setTvRead] = useState<TvStatusRead>({ state: 'loading' });
  const tvReadSeq = useRef(0);
  useEffect(() => {
    const seq = ++tvReadSeq.current;
    // Until this read answers, the last one may be out of date (the switch just changed, or Gym
    // TVs just acted): it is not shown as current.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTvRead({ state: 'loading' });
    void (async () => {
      let next: TvStatusRead;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/gym-tvs`, { credentials: 'include' });
        const payload = (await response.json().catch(() => null)) as { tvs?: unknown } | null;
        next = response.ok && payload && Array.isArray(payload.tvs)
          ? { state: 'loaded', tvs: payload.tvs as GymTvListItem[], readAt: Date.now() }
          : { state: 'failed' };
      } catch {
        next = { state: 'failed' };
      }
      if (seq === tvReadSeq.current) setTvRead(next);
    })();
  }, [run.run_id, run.show_on_wall, tvStatusRefresh]);
  const tvStatus = tvStatusLine(tvRead, run.run_id);
  const tvReadAt = tvRead.state === 'loaded' ? formatGymTimeOfDay(new Date(tvRead.readAt)) : null;

  // Draw the clock again once a second while running; each draw works it out afresh, so a missed
  // tick costs nothing. While paused, or stopped because the run is no longer live, the interval is
  // off and the display holds the server's reading.
  const clockStopped = run.is_paused || notLiveFor === run.run_id;
  useEffect(() => {
    if (clockStopped) {
      setDisplaySeconds(clockBase.current.seconds);
      return;
    }
    setDisplaySeconds(clockNow());
    const id = setInterval(() => setDisplaySeconds(clockNow()), 1000);
    return () => clearInterval(id);
  }, [clockStopped, clockNow, run.run_id]);
  const clockStoppedNow = useRef(clockStopped);
  useEffect(() => {
    clockStoppedNow.current = clockStopped;
  }, [clockStopped]);

  // The plan being delivered, read from the existing browse route. The run can
  // be paused or finished without it, but blocks cannot be named or navigated
  // until it loads -- so its failure is its own visible state, never an
  // empty plan.
  // Each read is kept with the plan it read: after a run on another plan is taken over in place, the
  // earlier plan's read is not this run's, and the plan shows as loading until its own read answers
  // (CLASSRUN-1, A-F1). Only the latest read is applied: a late answer for the earlier plan is dropped.
  const [detailRead, setDetailRead] = useState<{
    readonly scriptId: string | null;
    readonly state: 'loading' | 'loaded' | 'unavailable';
    readonly detail: SessionScriptWithDetail | null;
  }>({ scriptId: initialRun.script_id, state: 'loading', detail: null });
  const detailIsThisRuns = detailRead.scriptId === run.script_id;
  const detail = detailIsThisRuns ? detailRead.detail : null;
  const detailState = detailIsThisRuns ? detailRead.state : 'loading';
  const detailSeq = useRef(0);
  const scriptId = run.script_id;

  // No state is set before the first await (the page's own convention): a plan not read yet shows
  // as 'loading', and the retry button sets it back before calling this again.
  const loadDetail = useCallback(async () => {
    const mine = ++detailSeq.current;
    if (scriptId === null) return;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/session-scripts?script_id=${encodeURIComponent(scriptId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('detail');
      const payload = (await response.json()) as { script?: SessionScriptWithDetail };
      if (!payload.script) throw new Error('detail');
      if (mine === detailSeq.current) setDetailRead({ scriptId, state: 'loaded', detail: payload.script });
    } catch {
      if (mine === detailSeq.current) setDetailRead({ scriptId, state: 'unavailable', detail: null });
    }
  }, [scriptId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDetail();
  }, [loadDetail]);

  const blocks: Block[] = detail?.blocks ?? [];
  // LIVEMIN-1: a step with no set minutes reads "You set the time" / "No set time", never its
  // placeholder; in a plan that holds one, every other step reads its own length (stepMinutesWords).
  const unsetPlan = holdsUnsetMinutes(blocks);
  const currentIndex = blocks.findIndex((block) => block.block_id === run.current_block_id);
  /** Moves this screen made that were saved ("run:block"), until End session's ticks below have used
   *  them: the run they bring adds no block of its own beyond the one moved to. */
  const landedHere = useRef(new Set<string>());
  /** The blocks this session reached, as this screen knows them (End session's ticks; see below).
   *  The ref is the record, so a kept finish's send reads it without waiting for a render; the
   *  state shows it. */
  type Reached = { runId: string; ids: readonly string[] };
  const reachedNow = useRef<Reached>({ runId: initialRun.run_id, ids: [] });
  const [reachedFor, setReachedFor] = useState<Reached>({ runId: initialRun.run_id, ids: [] });
  const addReached = useCallback((runId: string, adds: readonly string[], order?: readonly string[]) => {
    const current = reachedNow.current;
    const known = current.runId === runId ? current.ids : [];
    if (current.runId === runId && adds.every((id) => known.includes(id))) return;
    const union = [...known, ...adds.filter((id) => !known.includes(id))];
    reachedNow.current = { runId, ids: order ? order.filter((id) => union.includes(id)) : union };
    setReachedFor(reachedNow.current);
  }, []);
  /** A move this screen made was saved: the block moved to counts as reached from now, before the run
   *  the answer brings is applied, so its tick never drops in between. */
  const movedHere = useCallback((runId: string, blockId: string) => {
    if (reachedNow.current.runId !== runId) return;
    landedHere.current.add(`${runId}:${blockId}`);
    addReached(runId, [blockId]);
  }, [addReached]);
  /** A kept finish's ticked blocks that only a kept move ahead of it reached (see keptRunAction). */
  const keptOnlyBlocks = useRef(new WeakMap<object, readonly string[]>());
  const currentBlock = currentIndex >= 0 ? blocks[currentIndex] : null;
  // Run actions kept and not yet saved (W4 item 7): what each asks, in the order tapped, so the next
  // tap works from what the coach asked, not from the run as last read. Each entry is added once its
  // save is kept and goes with that save's answer, never another's; a later one wins. What is shown
  // as the run stays the server's.
  const [askedRuns, setAskedRuns] = useState<readonly AskedRun[]>([]);
  // Only what was asked of the run on screen: a save still kept for a run taken over in place does not
  // move this run's block, pause or TV switch (CLASSRUN-1).
  const asked = askedRuns
    .filter((entry) => entry.runId === run.run_id)
    .reduce<LiveSessionScriptRun>((all, entry) => ({ ...all, ...entry.asked }), run);
  const askedIndex = blocks.findIndex((block) => block.block_id === asked.current_block_id);
  const previousBlock = askedIndex > 0 ? blocks[askedIndex - 1] : null;
  const nextBlock = askedIndex >= 0 && askedIndex < blocks.length - 1 ? blocks[askedIndex + 1] : null;

  // Lane U2-6e (Overwatch Q4 = A): the current block's linked drill is read
  // when one of its Say, Watch or Fix lines is empty, and kept for the rest of
  // the run, so those lines show the drill's text instead of "Not written yet".
  const currentNeedsDrill = currentBlock !== null && blockNeedsDrillText(currentBlock);
  const drillTexts = useLinkedDrillText(currentNeedsDrill ? [currentBlock.drill_id as string] : []);

  // THE DRILL BEHIND THE CURRENT BLOCK (audit 2026-10-17 item 1). A plan made
  // from a template copies a step's name, minutes, scale, contact and note, not
  // the drill's setup, execution, cues or corrections. The coach opens the drill
  // the block links -- that version, through the drill library's own read
  // (readReferenceInstruction, as the Coach Cards page does) and its own
  // DrillDetail, with the block's scale level opened -- in place under the
  // block, so the session keeps running, and closes it to return to the block.
  // Opening writes nothing. The panel belongs to the block it was opened from:
  // when the session moves on it is closed (a read still loading is cancelled),
  // so going back to that block does not reopen it, and focus stays with the
  // control the coach used to move -- the Coach Cards page's rule.
  const drill = useDrillOpener();
  const { openKey: openDrillKey, close: closeDrill } = drill;
  const drillOpen = currentBlock !== null && openDrillKey === currentBlock.block_id;
  useEffect(() => {
    if (openDrillKey !== null && openDrillKey !== run.current_block_id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      closeDrill({ returnFocus: false });
    }
  }, [openDrillKey, run.current_block_id, closeDrill]);
  function toggleDrill(block: Block) {
    if (drill.openKey === block.block_id) {
      drill.close();
      return;
    }
    const referenceDrillId = block.drill_id;
    if (referenceDrillId === null) return;
    drill.open(block.block_id, `live-block-instructions-${block.block_id}`, (signal) =>
      readReferenceInstruction(referenceDrillId, signal),
    );
  }

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  // FLOOR-1 (27D-F3): End session was refused for these members, marked here (another device) after the
  // levels list was read. The list is read again (presenceReread) and the line names them above it.
  // Kept with its run: another run taken over in place starts with none of the last run's refusal.
  const [notShownFor, setNotShownFor] = useState<{ readonly runId: string; readonly ids: readonly string[] } | null>(null);
  const notShown = notShownFor && notShownFor.runId === run.run_id ? notShownFor.ids : null;
  const setNotShown = useCallback(
    (ids: readonly string[] | null) => setNotShownFor(ids === null ? null : { runId: run.run_id, ids }),
    [run.run_id],
  );
  const [presenceReread, setPresenceReread] = useState(0);
  // Who the last finish said its list showed: sent again when the list cannot be read after a refusal,
  // so that finish is checked (and refused again) rather than ending unchecked (reviewer A on FLOOR-1).
  const lastShown = useRef<{ readonly runId: string; readonly ids: readonly string[] } | null>(null);
  // The run whose finish was refused that way: until another run, an End session sent while the list
  // cannot be read says again who the list last showed. Kept apart from the refusal line, which
  // "Keep delivering" dismisses (Codex P2 on #2644).
  const shownOwedFor = useRef<string | null>(null);
  const refusedNotShown = useCallback((ids: unknown) => {
    shownOwedFor.current = run.run_id;
    setNotShown(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    setPresenceReread((count) => count + 1);
  }, [run.run_id, setNotShown]);
  // Set when this console hands the page a settled run; a finish once kept locks the run actions.
  const settledHere = useRef(false);
  // No run action while one is in hand, or once a finish is kept: it cannot be taken back, and an
  // action queued behind it would only be refused once the session has ended.
  const finishKept = askedRuns.some((entry) => entry.finish);
  const controlsLocked = actionBusy !== null || finishKept;
  // Once a kept finish lands this console goes, so a refusal said here meanwhile would go unread:
  // it is said in the page's list instead. Set when the finish is kept and when it is answered, so a
  // refusal arriving before the next render reads it right; the screens below ask through a getter.
  const finishKeptNow = useRef(finishKept);
  useEffect(() => {
    finishKeptNow.current = finishKept;
  }, [finishKept]);
  const isFinishWaiting = useCallback(() => finishKeptNow.current, []);
  // A finish in hand: kept, or being sent or kept right now (the queue may wait for the page's re-check
  // of who is signed in, and a one-shot finish is on its way). A log made then would be sent after the
  // finish and land on an ended session, as the server takes a log on any run (Codex P2, review
  // 6062374955; round 20, reviewer B): the log is locked for all of it. The ref answers a tap in flight.
  const finishInHand = finishKept || (actionBusy?.startsWith('finish-') ?? false);
  const finishAskedNow = useRef(false);
  const finishLineId = useId();
  // LIVECLASS-1: while a finish is in hand the finish fields take no typing, since what they hold
  // then is never sent. readOnly and aria-disabled, never disabled, so nothing loses focus. Nothing
  // is cleared: a refusal or a takeover opens them again with what they held.
  const fieldLock = finishInHand ? { readOnly: true, 'aria-describedby': finishLineId } : {};
  // Asked and not yet saved, in words beside the controls: the buttons follow what was asked, while
  // the badge, the block and the switch's state as saved are the server's.
  const askedNotSaved = [
    asked.is_paused !== run.is_paused ? (asked.is_paused ? 'Pause session' : 'Resume session') : null,
    asked.current_block_id !== run.current_block_id
      ? runActionLabel({ action: 'advance', to_block_id: asked.current_block_id }, blocks)
      : null,
    asked.show_on_wall !== run.show_on_wall
      ? runActionLabel({ action: 'show_on_wall', show: asked.show_on_wall }, blocks)
      : null,
  ].filter((words): words is string => words !== null);
  const askedLineId = `asked-not-saved-${run.run_id}`;
  // While this console is on the page; a save that resolves after it has gone gives its words to
  // the page's list instead, so they are said somewhere.
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);
  // SP-14 (lane SP14): the names of the members marked here when the finish was sent, so the page
  // can name them in what the finish answered, and the save queue's drop count then. One finish is
  // in hand at a time.
  const finishNames = useRef<Readonly<Record<string, string>>>({});
  const finishGeneration = useRef(0);
  // LIVESESS-1 PR a: the End session notes as the form holds them now (kept in step by an effect
  // below), the older text shown beside them, and whether the finish in hand may keep them: it is
  // tied to an account (kept by the save queue, or sent while the account was confirmed). A refusal
  // because someone marked here was not on the levels list keeps them for the account that typed them,
  // only if no drop came since the finish was sent (the queue's generation is unchanged).
  const notesNow = useRef<FinishNotes>(NO_NOTES);
  const olderNow = useRef<OlderFinishNotes>({});
  const finishTied = useRef(false);
  // Kept notes are, or were, in this console's form since the last drop: at a drop the three fields
  // and the older text are emptied, whatever was typed since, so the next person sees none of them
  // (reviewer A, finding 1). Not tied to a run: the form is not either (finding 4).
  const notesInForm = useRef(false);
  // What the form holds now is the refused run's only while this console still has that run: after a
  // takeover in place the form may hold the new run's notes (reviewer A, finding 7).
  const keepRefusedNotes = useCallback((runId: string): boolean => {
    if (!finishTied.current || runIdNow.current !== runId) return false;
    const kept = keepFinishNotes(runId, notesNow.current, olderNow.current, finishGeneration.current);
    if (kept) notesInForm.current = true;
    return kept;
  }, []);
  const settledByThisConsole = useCallback((settled: SettledRunSummary) => {
    // Only this console's own run settling quiets it: a kept finish for the run it had before a
    // takeover in place lands as an earlier session's, and the console goes on with its run (the
    // page keeps it; OVERWATCH 7419556953 on #2432, reviewer A).
    const current = settled.run_id === runIdNow.current;
    if (current) settledHere.current = true;
    // A drop of the kept saves since the finish was sent (a sign-out, another account, a 401): the
    // members' names and P22's words never reach the screen, even when its answer is read after the
    // drop (lane SP14; reviewer on e3a0183d). The run's settle is handed over all the same.
    const { levels, ...withoutLevels } = settled;
    onSettled(levels && saveQueueGeneration() !== finishGeneration.current ? withoutLevels : settled, current);
  }, [onSettled]);
  // The finish's answer, with what it answered for the levels its body sent (none sent: the run as before).
  const settledFromAnswer = useCallback(
    (payload: Record<string, unknown>, settled: SettledRunSummary, body: Record<string, unknown>): SettledRunSummary => {
      const levels = settledLevelsOf(payload, body, finishNames.current);
      return levels ? { ...settled, levels } : settled;
    },
    [],
  );
  // The page keeps its live-floor saves (W4 item 7): it learns who is signed in when it opens.
  // True once that ask has ended without an answer, or the sign-in may have changed before one came: the
  // log panel may then be used by someone this page cannot name, so the first account it does confirm is
  // taken for another one.
  const usedUnnamed = useRef(false);
  useEffect(() => {
    void prepareSaveQueue().then(() => { usedUnnamed.current = !saveQueueHoldsAccount(); });
  }, []);

  // ---- Log an intervention against THIS run --------------------------
  // The picklists a coach needs to log one: the roster they coach, and the
  // ACTIVE protocols (a retired or draft protocol is not a live plan to
  // execute against). Both load independently of the script plan above --
  // a failed script-plan read must not also hide this control.
  const [logAthletes, setLogAthletes] = useState<InterventionAthleteOption[]>([]);
  const [logAthletesState, setLogAthletesState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [logProtocols, setLogProtocols] = useState<InterventionProtocolOption[]>([]);
  const [logProtocolsState, setLogProtocolsState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  // The log panel belongs to one account: this numbers its loads. A drop (another account, a sign-out)
  // empties the panel and leaves this null until the account is confirmed; then everything in it is
  // read again as that account.
  const [logAccount, setLogAccount] = useState<number | null>(0);
  const logLoads = useRef(0);
  // Counts the emptyings, so an answer to an earlier person's tap is known when it comes; and whether a
  // log sent today's way (not kept) is still without its answer.
  const logPanelEpoch = useRef(0);
  const logSending = useRef(false);
  // Whether the panel's words are about a log sent that way, not a tap that was never sent.
  const logToldOf = useRef(false);
  useEffect(() => {
    if (logAccount === null) return undefined;
    // Also gone the moment the panel is emptied: an answer can come before this effect is cleaned up.
    const epoch = logPanelEpoch.current;
    let cleaned = false;
    const gone = () => cleaned || logPanelEpoch.current !== epoch;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include' });
        if (!response.ok) throw new Error('athletes');
        const payload = (await response.json()) as { items?: InterventionAthleteOption[] };
        if (gone()) return;
        setLogAthletes(payload.items ?? []);
        setLogAthletesState('loaded');
      } catch {
        if (gone()) return;
        setLogAthletes([]);
        setLogAthletesState('unavailable');
      }
    })();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-protocols`, { credentials: 'include' });
        if (!response.ok) throw new Error('protocols');
        const payload = (await response.json()) as { items?: InterventionProtocolOption[] };
        if (gone()) return;
        setLogProtocols((payload.items ?? []).filter((p) => p.status === 'active'));
        setLogProtocolsState('loaded');
      } catch {
        if (gone()) return;
        setLogProtocols([]);
        setLogProtocolsState('unavailable');
      }
    })();
    return () => { cleaned = true; };
  }, [logAccount]);

  // The sign-in may have changed and is being checked: the panel hides its names and rows and takes no log.
  // What it holds is kept: the same account confirmed again finds it as it was, any other empties it.
  const [logInDoubt, setLogInDoubt] = useState(saveQueueAccountInDoubt);
  const [logOpen, setLogOpen] = useState(false);
  // After a drop, ask who is signed in now. While that is not known, ask again whenever the page is
  // returned to, comes back online, or the panel is opened (an ask that is still out is not doubled).
  useEffect(() => {
    if (logAccount !== null) return undefined;
    const ask = () => { if (document.visibilityState !== 'hidden') void prepareSaveQueue(); };
    ask();
    document.addEventListener('visibilitychange', ask);
    window.addEventListener('focus', ask);
    window.addEventListener('online', ask);
    return () => {
      document.removeEventListener('visibilitychange', ask);
      window.removeEventListener('focus', ask);
      window.removeEventListener('online', ask);
    };
  }, [logAccount, logOpen]);
  // Read by a kept log's answer: words set in a closed panel would never be seen.
  const logOpenNow = useRef(false);
  useEffect(() => { logOpenNow.current = logOpen; }, [logOpen]);
  const [logAthleteId, setLogAthleteId] = useState('');
  const [logProtocolId, setLogProtocolId] = useState('');
  // Opens unanswered: the panel is for work delivered in this session, which may be over by now.
  const [logStart, setLogStart] = useState(START_UNANSWERED);
  const [logBusy, setLogBusy] = useState(false);
  const [logError, setLogError] = useState('');
  // Kept logs not yet saved: said in the log panel too, where the coach tapped (W4 item 7).
  // One entry per kept log, keyed by its pair's request key: the same pair tapped twice is one log.
  const [logsWaiting, setLogsWaiting] = useState<readonly { save: object; key: unknown }[]>([]);
  const logsWaitingCount = new Set(logsWaiting.map((entry) => entry.key)).size;
  const [loggedInterventions, setLoggedInterventions] = useState<LoggedIntervention[]>([]);
  // LIVECLASS-1: what the server holds as logged in this run, by anyone, read when the console opens,
  // when the run changes, and when the page is shown again (useRereadOnReturn: a newer read aborts the
  // one before). Only rows for athletes this account may reach come back (the route's gate). A failed
  // read keeps the rows already read for this run and says so; it never stops a log.
  const [runLogs, setRunLogs] = useState<{
    readonly runId: string;
    readonly failed: boolean;
    readonly items: readonly (LoggedIntervention & { lineage_id: string })[];
  }>({ runId: initialRun.run_id, failed: false, items: [] });
  const readRunLogs = useCallback(async (signal: AbortSignal) => {
    if (logAccount === null) return;
    const epoch = logPanelEpoch.current;
    const runId = run.run_id;
    const deadline = new AbortController();
    const stop = () => deadline.abort();
    signal.addEventListener('abort', stop);
    // A deadline on the whole read, its body included: a read that hangs is a failed one.
    const timer = setTimeout(stop, 10_000);
    let items: (LoggedIntervention & { lineage_id: string })[] | null = null;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/intervention-executions?session_run_id=${encodeURIComponent(runId)}`,
        { method: 'GET', credentials: 'include', cache: 'no-store', signal: deadline.signal },
      );
      const payload = response.ok ? ((await response.json()) as { items?: unknown }) : null;
      if (payload && Array.isArray(payload.items)) {
        items = (payload.items as (RunExecution & {
          session_run_id: string | null;
          lineage_id: string;
          athlete_name: string | null;
          protocol_title: string | null;
        })[])
          .filter((item) => item.session_run_id === runId)
          .map((item) => ({
            execution_id: item.execution_id,
            lineage_id: item.lineage_id,
            run_id: runId,
            athlete_name: item.athlete_name ?? 'Name not available',
            protocol_title: item.protocol_title ?? 'Intervention',
            created_at: item.created_at,
          }));
      }
    } catch {
      items = null;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    // Emptied since: the rows are the last account's, even before this read is aborted.
    if (signal.aborted || logPanelEpoch.current !== epoch) return;
    const read = items;
    setRunLogs((current) => read
      ? { runId, failed: false, items: read }
      : { runId, failed: true, items: current.runId === runId ? current.items : [] });
  }, [run.run_id, logAccount]);
  useRereadOnReturn(readRunLogs);
  // Shown: this tablet's own logs of this run that the read has not returned yet, then the server's.
  // One record once: matched by its id, and by its lineage (a corrected log keeps the first id there).
  const serverLogs = runLogs.runId === run.run_id ? runLogs.items : [];
  const serverLogIds = new Set(serverLogs.flatMap((item) => [item.execution_id, item.lineage_id]));
  const loggedHere: readonly LoggedIntervention[] = [
    ...loggedInterventions.filter((item) => item.run_id === run.run_id && !serverLogIds.has(item.execution_id)),
    ...serverLogs,
  ];
  const runLogsUnread = runLogs.runId === run.run_id && runLogs.failed;
  // A drop (a sign-out, another account, a 401) tells this screen nothing: once nothing kept is
  // waiting on the page, nothing is asked, no finish waits and no log waits here either. (Each is
  // added only once its save is kept, so the queue's own notices while it takes a save clear nothing
  // of it.)
  useEffect(
    () =>
      subscribeSaveQueue(() => {
        if (!queueIdle()) return;
        setAskedRuns([]);
        setLogsWaiting([]);
      }),
    [],
  );

  // ONE TAP, ONE INTERVENTION (finding F-135). A read that finds nothing does not prove a write
  // still in flight will not commit after it, so a retry must not be a new log. Each tap of an
  // athlete and protocol in this run gets one random request key, sent again on every retry of
  // that pair while its answer is unsettled; the server answers a repeated key with the execution
  // the first send started (POST intervention-executions, request_key). Only an answer about THIS
  // tap ends it: logged (said by the server or found by the check), or its key refused as another
  // intervention's. Any other refusal keeps the key -- a refused retry says nothing about an
  // earlier send still in flight, and a key that names nothing is simply written. Null marks a pair
  // whose key could not be made (no randomUUID); then none is sent, as before.
  const logRequestKeys = useRef(new Map<string, string | null>());
  // Each pair key belongs to the account whose kept log first sent it, or whose log the server says
  // it wrote. The server answers a repeated key within the organization, so another account's tap of
  // the same pair (someone else signed in on this page) sends its own key, one per pair key and
  // account: it never replays the last person's log as theirs, and their own second tap is still one
  // log. A landed log retires its pair key, so a later tap of the pair gets new keys altogether.
  const pairKeyAccounts = useRef(new Map<string, string>());
  const accountPairKeys = useRef(new Map<string, string>());
  // Which kept log each key's first answer went to: any other log answered with that record is a later tap.
  const keyLanders = useRef(new Map<string, object>());

  // A protocol authored for one specific athlete never applies to another --
  // the server enforces this too (startExecution), but narrowing the list
  // here means a coach cannot even select a mismatched pair.
  const availableProtocols = logProtocols.filter(
    (protocol) => !protocol.athlete_id || protocol.athlete_id === logAthleteId,
  );

  // This athlete's executions already tied to this run under this protocol, newest first, from
  // the existing ledger read; null when the read fails, times out, or its answer has no list.
  const readRunExecutions = useCallback(
    async (
      athleteId: string,
      protocolId: string,
      signal?: AbortSignal,
    ): Promise<RunExecution[] | null> => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/intervention-executions?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', cache: 'no-store', signal },
        );
        if (!response.ok) return null;
        const payload = (await response.json()) as {
          items?: (RunExecution & { session_run_id: string | null; protocol_id: string })[];
        };
        if (!Array.isArray(payload.items)) return null;
        return payload.items.filter((item) => item.session_run_id === run.run_id && item.protocol_id === protocolId);
      } catch {
        return null;
      }
    },
    [run.run_id],
  );

  const keptLog = useCallback(
    (
      athleteId: string,
      protocolId: string,
      athleteName: string,
      protocolTitle: string,
      pairKey: string | null,
      forgetPairKey: () => void,
      resolved: { done: boolean },
      answers: InterventionStart,
    ): KeptSave => {
      let firstSend = false;
      // The record this log was answered with is an earlier tap's, or lacks something this one said.
      let answersDropped = false;
      let keyUnread = false;
      // A send of this "Now" went without its time; and the record it was answered with holds none.
      let startDropped = false;
      let savedWithoutStart = false;
      const offPanel = () => !onPage.current || finishKeptNow.current || !logOpenNow.current;
      let refusal: { error?: string; code?: string } = {};
      let landedItem: RunExecution | null = null;
      // Who sent it last, and under which key.
      let sent: { by: string; key: string } | null = null;
      const label = `Intervention log: ${protocolTitle}`;
      const settleOnce = () => {
        resolved.done = true;
        setLogsWaiting((entries) => entries.filter((entry) => entry.save !== resolved));
      };
      let settledIn = saveQueueGeneration();
      const showLogged = (item: { execution_id: string; created_at: string }) => {
        forgetPairKey();
        if (saveQueueGeneration() !== settledIn) return;
        // A second tap of the same pair is answered with the same record: listed once.
        setLoggedInterventions((items) => (items.some((logged) => logged.execution_id === item.execution_id) ? items : [
          { execution_id: item.execution_id, run_id: run.run_id, athlete_name: athleteName, protocol_title: protocolTitle, created_at: item.created_at },
          ...items,
        ]));
      };
      return {
        // No athlete name: the line can outlive the log panel on a shared floor screen.
        label,
        send: ({ signal, requestKey, madeByAccountId, msSinceMadeIfSure, first }) => {
          firstSend = first;
          if (answers.when === 'now' && msSinceMadeIfSure === null) startDropped = true;
          let key = requestKey;
          if (pairKey) {
            const owner = pairKeyAccounts.current.get(pairKey);
            if (owner === undefined) pairKeyAccounts.current.set(pairKey, madeByAccountId);
            if (owner === undefined || owner === madeByAccountId) key = pairKey;
            else {
              const slot = `${pairKey} ${madeByAccountId}`;
              key = accountPairKeys.current.get(slot) ?? requestKey;
              accountPairKeys.current.set(slot, key);
            }
          }
          sent = { by: madeByAccountId, key };
          return fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              athlete_id: athleteId,
              protocol_id: protocolId,
              session_run_id: run.run_id,
              // The pair's own key while it is unsaved (F-135): a second tap of the same pair, or a
              // retry after today's "Try again", is the same log, never a second one.
              request_key: key,
              made_by_account_id: madeByAccountId,
              ...startBody(answers, msSinceMadeIfSure),
            }),
            signal,
          });
        },
        answerOf: async (response) => {
          const payload = (await response.clone().json().catch(() => ({}))) as {
            item?: HeldStart & { recorded_by_account_id?: unknown; started_by_account_id?: unknown; version?: unknown };
            replayed?: unknown;
            error?: string;
            code?: string;
          };
          if (isRefusal(response.status) && response.status !== 408 && response.status !== 429) {
            refusal = payload;
            if (payload.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' && pairKey && sent?.key === pairKey) {
              // As for a replay below: the pair's key may be another account's log. Then this one is
              // not written, and goes again under its own key.
              const held = await readRunExecutions(
                athleteId,
                protocolId,
                typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined,
              );
              keyUnread = held === null;
              const owner = startedBy(held?.find((item) => item.request_key === pairKey));
              if (owner !== null && owner !== sent.by) {
                pairKeyAccounts.current.set(pairKey, owner);
                return 'unknown';
              }
            }
            return 'refused';
          }
          // The pair's key wrote another account's log (a key first sent on today's path, then someone
          // else signed in): this log is not written. The key is theirs; this one goes again under its own.
          // Whose it is is who started it, whoever has corrected it since (startedBy).
          const owner = startedBy(payload.item);
          if (response.ok && payload.replayed === true && pairKey && sent?.key === pairKey && owner !== null && owner !== sent.by) {
            pairKeyAccounts.current.set(pairKey, owner);
            return 'unknown';
          }
          if (!response.ok || !payload.item) return 'unknown';
          if (sent) {
            const lander = keyLanders.current.get(sent.key);
            if (lander === undefined) keyLanders.current.set(sent.key, resolved);
            // "Now" is not compared by the server, so an earlier tap may have given another start.
            const earlierTap = firstSend || (lander !== undefined && lander !== resolved);
            savedWithoutStart = startDropped && !payload.item.actual_start;
            answersDropped = payload.replayed === true && ((earlierTap && answers.when === 'now')
              || answersMissing(payload.item, savedWithoutStart ? { ...answers, when: '' } : answers));
          }
          return 'saved';
        },
        // A refused resend: does this run hold the log this save's own key started? Matched by the key
        // only: another tap of the same pair, from another tab or device of the same account, has its
        // own key and is never taken for this one (Codex P2 and OVERWATCH on #2178).
        checkLanded: async (signal) => {
          const last = sent;
          if (last === null) return null;
          // The key's record holds other answers, so this log's are not in it.
          if (refusal.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED') return false;
          const after = await readRunExecutions(athleteId, protocolId, signal);
          if (after === null || namesNoKeys(after)) return null;
          // Another account's log under a shared pair key (first sent on today's path) is not this one.
          landedItem = after.find((item) => item.request_key === last.key && (startedBy(item) ?? last.by) === last.by) ?? null;
          savedWithoutStart = startDropped && landedItem !== null && !landedItem.actual_start;
          return landedItem !== null;
        },
        onSaved: (response) => {
          settleOnce();
          settledIn = saveQueueGeneration();
          void (async () => {
            const item = response
              ? ((await response.json().catch(() => ({}))) as { item?: { execution_id: string; created_at: string } }).item
              : landedItem;
            if (item) showLogged(item);
          })();
          const words = (name: string | null) => (answersDropped ? alreadyLogged(protocolTitle, name) : SAVED_WITHOUT_START);
          if (!answersDropped && !savedWithoutStart) return undefined;
          if (offPanel()) return words(null);
          setLogError(words(athleteName));
          return undefined;
        },
        // Refused: said in the log panel, where the coach tapped.
        onRefused: (response, landed) => {
          settleOnce();
          if (refusal.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED') forgetPairKey();
          const reason = refusal.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED'
            ? (keyUnread ? LOG_UNCHECKED : alreadyLogged(protocolTitle, offPanel() ? null : athleteName))
            : refusalWords({ error: refusal.error, status: response.status }, LOG_REFUSALS, 'The intervention was not logged.');
          // Off the page, the page's list says it, after the save's own name.
          if (offPanel()) {
            return landed === null ? unknownOffPage('Check The Work before logging it again.') : reason;
          }
          setLogError(landed === null ? unknownOutcomeWords(label) : reason);
          return undefined;
        },
      };
    },
    [readRunExecutions, run.run_id],
  );

  const logIntervention = useCallback(async () => {
    // A finish in hand (see finishInHand): a log made now would be sent after it and land on an ended
    // session. The button is locked too; this covers a tap in flight.
    if (logBusy || finishKeptNow.current || finishAskedNow.current) return;
    if (notLiveNow.current === runIdNow.current) return;
    logToldOf.current = false;
    if (!logAthleteId || !logProtocolId) {
      setLogError('Pick an athlete and a protocol first.');
      return;
    }
    if (logStart.when === 'earlier' && !logStart.earlier) {
      setLogError('Say when it started, or pick another answer for when.');
      return;
    }
    const tapped = { perf: performance.now(), wall: Date.now() };
    // The next log is answered afresh; one given while this log was on its way is for it, and stays.
    const clearChoices = () => {
      setLogProtocolId('');
      setLogStart((current) => startAfter(logStart, current, START_UNANSWERED));
    };
    setLogBusy(true);
    setLogError('');
    const pair = JSON.stringify([run.run_id, logAthleteId, logProtocolId]);
    const keys = logRequestKeys.current;
    if (!keys.has(pair)) {
      keys.set(pair, typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null);
    }
    const requestKey = keys.get(pair) ?? null;
    const athleteName = logAthletes.find((a) => a.athlete_id === logAthleteId)?.full_name ?? logAthleteId;
    const protocolTitle = logProtocols.find((p) => p.protocol_id === logProtocolId)?.title ?? logProtocolId;
    // An answer that comes after the panel was emptied is for whoever tapped, not for whoever is here now.
    const madeIn = logPanelEpoch.current;
    const madeUnder = saveQueueGeneration();
    const accountMoved = () => logPanelEpoch.current !== madeIn || saveQueueGeneration() !== madeUnder;
    const showLogged = (item: { execution_id: string; created_at: string }) => {
      keys.delete(pair);
      if (logPanelEpoch.current !== madeIn) return;
      setLoggedInterventions((items) => [
        { execution_id: item.execution_id, run_id: run.run_id, athlete_name: athleteName, protocol_title: protocolTitle, created_at: item.created_at },
        ...items,
      ]);
      clearChoices();
    };
    try {
      // Kept on the open page (W4 item 7, OQ-3): resent with the pair's request key until it goes
      // through, instead of "Try again". The server writes it once however often it is sent (F-135),
      // and only for the account that made it (made_by_account_id, OQ-1). The choice is cleared once
      // kept; a second tap of the same pair while it is unsaved carries the same key.
      const resolved = { done: false };
      const kept = await keepSave(
        // Forgets the pair's key only while it is still this tap's: never a newer tap's key.
        keptLog(logAthleteId, logProtocolId, athleteName, protocolTitle, requestKey, () => {
          if (keys.get(pair) === requestKey) keys.delete(pair);
        }, resolved, logStart),
        () => !accountMoved(),
      );
      if (kept === 'kept') {
        // Said once kept (the account check settles first), unless it was answered already.
        if (!resolved.done) setLogsWaiting((entries) => [...entries, { save: resolved, key: requestKey ?? resolved }]);
        clearChoices();
        return;
      }
      // The account went while this waited to be kept: sent now, it would be the next person's.
      if (accountMoved()) {
        setLogError(LOG_ACCOUNT_CHANGED);
        return;
      }
      const say = (words: string) => {
        if (logPanelEpoch.current !== madeIn) return;
        logToldOf.current = true;
        setLogError(words);
      };
      logSending.current = true;
      // Today's way. The "before" picture, so a lost answer can be checked against it afterwards: an
      // earlier log of the same pair in this run (from before a reload, say) must not read as this
      // one. A failed read never stops the log, and a slow one holds it back three seconds at most.
      const before = await readRunExecutions(
        logAthleteId,
        logProtocolId,
        typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(3000) : undefined,
      );
      // The account went, or may have, during that read: nothing is sent, and the outcome is left open.
      if (accountMoved() || saveQueueAccountInDoubt()) {
        setLogError(LOG_UNCHECKED);
        return;
      }
      // Who this goes as: null when the page cannot say. Named, the server refuses it from anyone else.
      const sender = saveQueueAccountId();
      const msAgo = msSinceIfSure(tapped.perf, tapped.wall);
      const startDropped = logStart.when === 'now' && msAgo === null;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          // The link this whole control exists for: session_run_id ties the
          // execution to the run that is live right now, on the row the
          // server already has pilot_intervention_executions_session_run_fk for.
          body: JSON.stringify({
            athlete_id: logAthleteId,
            protocol_id: logProtocolId,
            session_run_id: run.run_id,
            ...(requestKey ? { request_key: requestKey } : {}),
            ...(sender ? { made_by_account_id: sender } : {}),
            ...startBody(logStart, msAgo),
          }),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          item?: HeldStart & { execution_id: string; created_at: string };
          replayed?: unknown;
          /** Whether the record a replay found was started by the account asking. */
          replayed_own?: unknown;
          error?: string;
          code?: string;
        };
        // The pair's key wrote another account's log (someone else signed in since): this one was not
        // written. The next tap of the pair gets a key of its own.
        if (response.ok && payload.replayed === true && payload.replayed_own === false) {
          keys.delete(pair);
          say(LOG_NOT_YOURS);
          return;
        }
        if (response.ok && payload.item) {
          showLogged(payload.item);
          if (payload.replayed === true && (logStart.when === 'now' || answersMissing(payload.item, logStart))) {
            say(alreadyLogged(protocolTitle, athleteName));
          } else if (startDropped && !payload.item.actual_start) say(SAVED_WITHOUT_START);
          return;
        }
        if (payload.code === 'SAVE_MADE_BY_ANOTHER_ACCOUNT') {
          say(LOG_ACCOUNT_CHANGED);
          return;
        }
        if (isRefusal(response.status)) {
          const reused = payload.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED';
          if (reused) keys.delete(pair);
          say(reused
            ? alreadyLogged(protocolTitle, athleteName)
            : refusalWords({ error: payload.error, status: response.status }, LOG_REFUSALS, 'The intervention was not logged. Try again.'));
          return;
        }
      } catch {
        // Thrown: the request may or may not have reached the server. Checked below.
      }
      const after = await readRunExecutions(logAthleteId, logProtocolId);
      if (after === null) {
        say(LOG_UNCHECKED);
        return;
      }
      // A tap that sent a key is matched by it alone (OVERWATCH 7158257725): another tab's tap of the
      // pair is never taken for this one, and this tap's own log is found even when an earlier attempt
      // of it landed late, into the before picture, or there is no before picture. Without a key, or
      // from a server that names none, any new log, as before.
      const byKey = requestKey !== null && requestKey !== undefined && !namesNoKeys(after);
      const known = new Set([...(before ?? []), ...loggedInterventions].map((item) => item.execution_id));
      const fresh = byKey
        ? after.filter((item) => item.request_key === requestKey)
        : after.filter((item) => !known.has(item.execution_id));
      if (fresh.length === 0) {
        say(LOG_NOT_SAVED);
        return;
      }
      // Without the before picture, a record this screen did not log cannot be placed (by key it can).
      // And only a record its sender started proves this log was saved: a key an earlier person sent can
      // name theirs. With the sender not known, that cannot be told.
      const mine = sender === null ? undefined : fresh.find((item) => startedBy(item) === sender);
      if ((!byKey && before === null) || !mine) {
        say(LOG_UNCHECKED);
        return;
      }
      showLogged(mine);
      const savedWithoutStart = startDropped && !mine.actual_start;
      if (answersMissing(mine, savedWithoutStart ? { ...logStart, when: '' } : logStart)) say(alreadyLogged(protocolTitle, athleteName));
      else say(savedWithoutStart ? SAVED_WITHOUT_START : LOG_SAVED);
    } finally {
      // Once the panel was emptied the button is the next person's, freed then.
      if (logPanelEpoch.current === madeIn) {
        logSending.current = false;
        setLogBusy(false);
      }
    }
  }, [keptLog, logAthleteId, logAthletes, logBusy, logProtocolId, logProtocols, logStart, loggedInterventions, readRunExecutions, run.run_id]);

  // A run can stop being live underneath this screen (finished on another
  // device, or settled by a race). The recovery is always the same: ask the
  // server what is live now, and either show that or hand control back.
  // The coach's live run as the server holds it now: the run, null for none, or 'unreadable'.
  const readLiveRun = useCallback(async (signal?: AbortSignal): Promise<LiveSessionScriptRun | null | 'unreadable'> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal,
      });
      if (!response.ok) return 'unreadable';
      const payload = (await response.json()) as { run?: LiveSessionScriptRun | null };
      return payload.run === undefined ? 'unreadable' : payload.run;
    } catch {
      return 'unreadable';
    }
  }, []);

  // Another run is live, or none is: show that one, or hand control back.
  const showOtherLiveRun = useCallback(
    (live: LiveSessionScriptRun | null, closePressed = false) => {
      // While "no longer live" shows over typed words, only "Close this screen" closes the console: a
      // kept tap answered meanwhile (resyncAfterNotLive) does not take the words away (OVERWATCH on #2783).
      // Another run live counts the same: taking it over here would move the words off the form.
      if ((!live || live.run_id !== runIdNow.current) && !closePressed && notLiveNow.current === runIdNow.current && holdsTypingNow.current) return;
      if (live) {
        applyServerRun(live);
        setActionError(RUN_OUT_OF_DATE);
        return;
      }
      // No run live and words typed here: they were never saved, so the console keeps them, with the
      // form open, until "Close this screen" (OVERWATCH comment 7701544713 on #2783).
      if (!closePressed && holdsTypingNow.current) {
        // A finish still kept here answers for itself (landed or refused); no line over it.
        if (finishKeptNow.current) return;
        setSettleOpen(true);
        setNotLiveFor(runIdNow.current);
        return;
      }
      onRunGone(RUN_GONE);
    },
    [applyServerRun, onRunGone, setNotLiveFor],
  );

  const resyncAfterNotLive = useCallback(async () => {
    // Once this run has settled here, a kept save refused because it is no longer live says nothing:
    // the page already says how it ended.
    if (settledHere.current) return;
    const live = await readLiveRun();
    if (live === 'unreadable') {
      setActionError('This session may no longer be live, and the server could not be reached to confirm. Reload to recover the real state.');
      return;
    }
    showOtherLiveRun(live);
  }, [readLiveRun, showOtherLiveRun]);

  // A step move refused because the class has moved on another device (WEEKONE-1 PR c), whether it
  // was sent at once or kept: one line, said once however many taps were refused. It names the step
  // the refusal's answer gives, the step the other screen moved the class to, then reads the run:
  // read, the console shows it, so the buttons work from that step; not read, the refusal's step
  // stays named, never a blank name and never the old step as if it were current. The read names
  // the step only when the refusal gave none of this plan's steps: by the time it is served, a
  // later kept tap of this tablet's own may have landed, and that is not where the other screen
  // moved the class. The queue does not wait for the read, so a read that is older than an answer
  // applied since it started is dropped: it would put the screen back.
  const classMovedElsewhere = useCallback(async (step: unknown) => {
    const nameOf = (id: unknown) =>
      typeof id === 'string' ? detail?.blocks.find((block) => block.block_id === id)?.block_label : undefined;
    const say = (name: string | undefined) => {
      // Said as what happened, so it stays true after later moves land.
      setActionError(name
        ? `This move was not made: the class had already moved to ${name} on another screen.`
        : 'This move was not made: the class had already moved on another screen.');
    };
    const refusedName = nameOf(step);
    say(refusedName);
    const answersBefore = serverAnswers.current;
    const live = await readLiveRun();
    if (live === 'unreadable' || settledHere.current) return;
    if (serverAnswers.current !== answersBefore) return;
    if (live && live.run_id === run.run_id) {
      applyServerRun(live);
      if (!refusedName) say(nameOf(live.current_block_id));
      return;
    }
    showOtherLiveRun(live);
  }, [applyServerRun, detail, readLiveRun, run.run_id, showOtherLiveRun]);

  // This run among the gym's finished sessions: its settled row, null when it is not there settled,
  // or 'unreadable'.
  const readSettledRun = useCallback(async (signal?: AbortSignal): Promise<SettledRunSummary | null | 'unreadable'> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs?finished=true`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal,
      });
      if (!response.ok) return 'unreadable';
      const payload = (await response.json()) as { runs?: SettledRunSummary[] };
      if (!Array.isArray(payload.runs)) return 'unreadable';
      const settled = payload.runs.find((item) => item.run_id === run.run_id);
      return settled && (settled.run_state === 'completed' || settled.run_state === 'abandoned') ? settled : null;
    } catch {
      return 'unreadable';
    }
  }, [run.run_id]);

  // A run action whose answer proved nothing: read what the server holds and say that.
  const recoverRunAction = useCallback(
    async (body: Record<string, unknown>) => {
      const live = await readLiveRun();
      if (live === 'unreadable') {
        setActionError(RUN_UNCHECKED);
        return;
      }
      if (live && live.run_id === run.run_id) {
        applyServerRun(live);
        const words = body.action === 'finish' ? null : savedRunWords(body, live, detail?.blocks ?? []);
        setActionError(words ? `No clear answer came back, but the server shows it was saved: ${words}.` : RUN_NOT_SAVED);
        return;
      }
      if (body.action !== 'finish') {
        showOtherLiveRun(live);
        return;
      }
      // This run is no longer live: a finish that landed is among the gym's finished sessions.
      const settled = await readSettledRun();
      if (settled === 'unreadable') setActionError(RUN_UNCHECKED);
      else if (settled) {
        forgetFinishNotes(run.run_id);
        // Its answer was lost: what it answered for any levels sent with it is not known, never none.
        settledByThisConsole(sentLevels(body)
          ? { ...settled, levels: { answer: null, names: finishNames.current, sentSparring: sentSparringMember(body) } }
          : settled);
      } else setActionError(RUN_END_UNKNOWN);
    },
    [applyServerRun, detail, readLiveRun, readSettledRun, run.run_id, settledByThisConsole, showOtherLiveRun],
  );

  // A run action kept on the open page (W4 item 7, OQ-3; OW27-35 A): sent now, or after the saves
  // before it, and resent until it goes through, with the waiting words meanwhile. Every send carries
  // the save's own request key: the server records it with the action and answers a resend of a key
  // it holds as saved (`replayed`), writing nothing more. A refused RESEND is decided by that key
  // before any failed words (condition 2): RUN_REFUSED_AFTER_KEY means it never landed, and any other
  // refusal leaves it not known.
  const keptRunAction = useCallback(
    (body: Record<string, unknown>, resolved: { done: boolean }): KeptSave => {
      const blocks = detail?.blocks ?? [];
      let refusal: { error?: string; athlete_ids?: unknown; current_block_id?: unknown } = {};
      const label = runActionLabel(body, blocks);
      // What this save asked goes with its own answer, saved or refused.
      const releaseAsked = () => {
        resolved.done = true;
        if (body.action === 'finish') finishKeptNow.current = false;
        setAskedRuns((entries) => entries.filter((entry) => entry.save !== resolved));
      };
      // A finish's blocks ticked only by a kept move ahead of it: the queue sends in order, so by this
      // save's first send each such move is saved (its block reached) or refused (its tick goes, unless
      // the block was reached another way). Settled at the first send; every resend sends the same.
      let sent: Record<string, unknown> | null = null;
      const toSend = () => {
        if (sent) return sent;
        const keptOnly = keptOnlyBlocks.current.get(body);
        const reachedIds = reachedNow.current.runId === run.run_id ? reachedNow.current.ids : [];
        sent = keptOnly && Array.isArray(body.blocks_done)
          ? { ...body, blocks_done: (body.blocks_done as string[]).filter((id) => !keptOnly.includes(id) || reachedIds.includes(id)) }
          : body;
        return sent;
      };
      return {
        label,
        send: ({ signal, requestKey }) =>
          fetch(`${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(run.run_id)}`, {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...toSend(), request_key: requestKey }),
            signal,
          }),
        answerOf: async (response) => {
          const payload = (await response.clone().json().catch(() => ({}))) as { run?: unknown; replayed?: unknown; error?: string };
          // 408 and 429 say "not now", not "no": sent again, as the queue's default does.
          if (isRefusal(response.status) && response.status !== 408 && response.status !== 429) {
            refusal = payload;
            return 'refused';
          }
          // A yes without the run proves nothing (it is sent again: it sets a state), unless it says an
          // earlier send of this key landed: a live action on a run that has ended since has no run.
          return response.ok && (payload.run || payload.replayed === true) ? 'saved' : 'unknown';
        },
        // Decided by this save's own key: no read of the run, whose state another tab or device could match.
        checkLanded: async () => (refusal.error !== undefined && RUN_REFUSED_AFTER_KEY.has(refusal.error) ? false : null),
        onSaved: (response) => {
          if (body.action === 'advance' && typeof body.to_block_id === 'string') movedHere(run.run_id, body.to_block_id);
          releaseAsked();
          void (async () => {
            // A finish of this run accepted: its notes are recorded, nothing is kept (LIVESESS-1 PR a).
            if (body.action === 'finish') forgetFinishNotes(run.run_id);
            const payload: Record<string, unknown> & { run?: LiveSessionScriptRun | SessionScriptRunRow | null; replayed?: unknown } = response
              ? ((await response.json().catch(() => ({}))) as Record<string, unknown>)
              : {};
            if (!payload.run) {
              // An earlier send landed, and the run has ended since (not here): the console resyncs.
              if (payload.replayed === true) void resyncAfterNotLive();
              return;
            }
            if (body.action === 'finish') settledByThisConsole(settledFromAnswer(payload, payload.run, body));
            else applyServerRun(payload.run as LiveSessionScriptRun);
          })();
        },
        // Refused: said on the console, where the coach tapped (not in the page's waiting list).
        onRefused: (response, landed) => {
          releaseAsked();
          if (settledHere.current) return undefined;
          // Never sent again: the queue has let it go. The kept taps behind it are each judged by their own from-step.
          if (refusal.error === RUN_MOVED_ELSEWHERE) {
            void classMovedElsewhere(refusal.current_block_id);
            return undefined;
          }
          if (refusal.error === 'SESSION_RUN_NOT_LIVE' || refusal.error === 'SESSION_RUN_NOT_FOUND') {
            // No End session form comes back for a run no longer live: nothing is kept for it.
            forgetFinishNotes(run.run_id);
            void resyncAfterNotLive();
            if (body.action !== 'finish') return undefined;
            // A finish the session ended without (another tab or device, the idle close) loses what was
            // entered when ending it. The console says the session has ended (typed words stay on screen
            // until Close, LIVECLASS-1 PR b), so the page's list names this finish too: not saved, or not
            // known (round 17, reviewers A and B). The coach's notes themselves are never repeated there.
            return landed === null
              ? unknownOffPage('Check this session under Finished sessions.')
              : `This tap did not end the session: ${goneWords(refusal.error)}. What was entered with it was not recorded.`;
          }
          // Someone marked here the levels list did not show: nothing was saved and the session is live.
          if (refusal.error === PRESENT_NOT_SHOWN && body.action === 'finish') {
            refusedNotShown(refusal.athlete_ids);
            // The notes stay on this page for the account that typed them (LIVESESS-1 PR a).
            const kept = keepRefusedNotes(run.run_id);
            if (onPage.current) return undefined;
            return kept
              ? NOTES_KEPT_OFF_PAGE
              : 'This tap did not end the session: someone marked here was not on its contact level list. What was entered with it was not recorded. Open the class screen to set their level and end the session again.';
          }
          // A refused resend that could not be checked: whether an earlier send landed is not known.
          const reason = describeRunError(refusal.error, response.status);
          // Off the page, the page's list says it, after the save's own name.
          // A finish's own refusal is said here: its release above has cleared the flag, and the console stays.
          if (!onPage.current || finishKeptNow.current) {
            return landed === null ? unknownOffPage('Check the session on the class screen before doing it again.') : reason;
          }
          setActionError(landed === null ? unknownOutcomeWords(label) : reason);
          return undefined;
        },
      };
    },
    [applyServerRun, classMovedElsewhere, detail, keepRefusedNotes, movedHere, refusedNotShown, resyncAfterNotLive, run.run_id, settledByThisConsole, settledFromAnswer],
  );

  const mutateRun = useCallback(
    async (body: Record<string, unknown>, busyKey: string): Promise<void> => {
      // One mutation at a time: a double-tapped control must not race itself.
      // (Pause/resume are additionally idempotent server-side.) The lock holds
      // through any recovery read below, and while the queue takes the save.
      if (actionBusy) return;
      // The server no longer has this run live: nothing is sent for it (LIVECLASS-1).
      if (notLiveNow.current === runIdNow.current) return;
      setActionBusy(busyKey);
      setActionError('');
      if (body.action === 'finish') {
        finishAskedNow.current = true;
        setNotShown(null);
      }
      try {
        // Kept on the open page (W4 item 7). Not kept (the page does not know who is signed in):
        // sent once, and a lost answer read back, as before.
        // What it asks is what the next tap works from once it is kept (the account check settles
        // first, under this tap's busy lock), unless it was answered already.
        const resolved = { done: false };
        if ((await keepSave(keptRunAction(body, resolved))) === 'kept') {
          // Kept: tied to the account the queue holds it for.
          if (body.action === 'finish') finishTied.current = true;
          const askedHere = askedByRunAction(body);
          if (!resolved.done && (askedHere || body.action === 'finish')) {
            if (body.action === 'finish') finishKeptNow.current = true;
            setAskedRuns((entries) => [...entries, { save: resolved, asked: askedHere ?? {}, finish: body.action === 'finish', runId: run.run_id }]);
          }
          return;
        }
        let response: Response;
        try {
          response = await fetch(
            `${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(run.run_id)}`,
            {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
          );
        } catch {
          await recoverRunAction(body);
          return;
        }

        const payload = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
          run?: LiveSessionScriptRun | SessionScriptRunRow;
          error?: string;
        };

        if (isRefusal(response.status)) {
          // Sent at once and refused: this screen was behind another device. Read the run now.
          if (payload.error === RUN_MOVED_ELSEWHERE) {
            await classMovedElsewhere(payload.current_block_id);
            return;
          }
          if (payload.error === 'SESSION_RUN_NOT_LIVE' || payload.error === 'SESSION_RUN_NOT_FOUND') {
            forgetFinishNotes(run.run_id);
            await resyncAfterNotLive();
            return;
          }
          if (payload.error === PRESENT_NOT_SHOWN && body.action === 'finish') {
            refusedNotShown(payload.athlete_ids);
            keepRefusedNotes(run.run_id);
            return;
          }
          setActionError(describeRunError(payload.error, response.status));
          return;
        }

        if (!response.ok || !payload.run) {
          await recoverRunAction(body);
          return;
        }
        if (body.action === 'finish') {
          forgetFinishNotes(run.run_id);
          settledByThisConsole(settledFromAnswer(payload, payload.run, body));
          return;
        }
        const answered = payload.run as LiveSessionScriptRun;
        // A move made here, answered at the block asked: End session's ticks add only that block.
        if (body.action === 'advance' && typeof body.to_block_id === 'string' && answered.run_id === run.run_id
          && answered.current_block_id === body.to_block_id) {
          movedHere(run.run_id, body.to_block_id);
        }
        applyServerRun(answered);
      } finally {
        if (body.action === 'finish') finishAskedNow.current = false;
        setActionBusy(null);
      }
    },
    [actionBusy, applyServerRun, classMovedElsewhere, keepRefusedNotes, keptRunAction, recoverRunAction, refusedNotShown, resyncAfterNotLive, movedHere, run.run_id, setNotShown, settledByThisConsole, settledFromAnswer],
  );

  // ---- Finish / abandon -------------------------------------------------
  // Two steps on purpose: "End session" only opens the settle panel, and the
  // panel's own buttons name the outcome they record. A stray tap on the floor
  // must never settle a session. (The panel's open state is declared above, with the not-live state.)
  const [blocksCompleted, setBlocksCompleted] = useState('');
  // WHICH BLOCKS WERE DONE (RUNS-1, 26C-F2). With this run's own plan on screen the coach ticks the
  // blocks done instead of typing a count. Without the plan (a plain session, or a plan that could
  // not be read here) the typed box stays, so nothing is made up.
  // THE TICKS START AS THE BLOCKS THIS SESSION REACHED (WEEKONE-1 PR b; Overwatch on #2754, replacing
  // its #2661 choice of "every block"). Nothing stores which blocks a run passed through, so this
  // screen keeps them (reachedFor): what it did not see itself (the first read, a reload, a takeover,
  // a move made on another screen, a move made here whose answer was lost) counts as every block up
  // to the current one; a move this screen made adds only the block moved to, so a jump leaves the
  // blocks jumped over unticked: from the tap while it is kept to send (askedRuns; a refusal takes
  // that tick away unless the block was reached another way), and from its save (movedHere), with no
  // gap before the run it brings; and nothing is ever taken away, so stepping back keeps the blocks
  // already taught.
  // The coach's own changes (tickedFor.added / removed) sit on top: blocks reached later are still
  // ticked, and a block the coach unticked stays unticked, whether or not the form was closed between.
  // touched: the coach changed a tick on this run. An ABANDONED finish records the ticks only then
  // (Overwatch on #2661, option A). A completed finish records the ticks shown.
  const blockIdsKey = blocks.map((block) => block.block_id).join('|');
  useEffect(() => {
    const ids = blockIdsKey === '' ? [] : blockIdsKey.split('|');
    const at = ids.indexOf(run.current_block_id ?? '');
    if (at < 0) return;
    const key = `${run.run_id}:${ids[at]}`;
    const madeHere = landedHere.current.delete(key);
    const known = reachedNow.current.runId === run.run_id ? reachedNow.current.ids : [];
    addReached(run.run_id, known.length > 0 && madeHere ? [ids[at]] : ids.slice(0, at + 1), ids);
  }, [run.run_id, run.current_block_id, blockIdsKey, addReached]);
  const reached = reachedFor.runId === run.run_id ? reachedFor.ids : [];
  // Moves of this run tapped here and kept, not yet answered, in the order tapped.
  const movesKept = askedRuns
    .filter((entry) => entry.runId === run.run_id)
    .flatMap((entry) => (entry.asked.current_block_id ? [entry.asked.current_block_id] : []));
  type TickChanges = { runId: string; added: readonly string[]; removed: readonly string[]; touched: boolean };
  const [tickedFor, setTickedFor] = useState<TickChanges>(
    { runId: initialRun.run_id, added: [], removed: [], touched: false },
  );
  const changes: Omit<TickChanges, 'runId'> = tickedFor.runId === run.run_id ? tickedFor : { added: [], removed: [], touched: false };
  const ticked = [...reached, ...movesKept, ...changes.added].filter((id) => !changes.removed.includes(id));
  const ticksTouched = changes.touched;
  // A count typed while the plan was still loading is kept as typed, and a plan longer than the
  // route takes in one finish keeps the typed box too, as does a current block not in the plan on
  // screen (the ticks would have nothing to start from).
  const tickBlocks = !isPlain && detailState === 'loaded' && detail !== null
    && detail.script_id === run.script_id && blocks.length > 0 && blocks.length <= BLOCKS_DONE_MAX
    && currentIndex >= 0 && blocksCompleted.trim() === '';
  const blocksDone = blocks.filter((block) => ticked.includes(block.block_id)).map((block) => block.block_id);
  const toggleBlockDone = (blockId: string) => {
    const untick = ticked.includes(blockId);
    setTickedFor({
      runId: run.run_id,
      added: untick ? changes.added.filter((id) => id !== blockId) : [...changes.added, blockId],
      removed: untick ? [...changes.removed, blockId] : changes.removed.filter((id) => id !== blockId),
      touched: true,
    });
  };
  const tickEveryBlock = () => setTickedFor({ runId: run.run_id, added: blocks.map((block) => block.block_id), removed: [], touched: true });
  // A count the coach stated when starting is theirs: it is kept, and the marks do not replace it.
  // (A run taken over in place sets its own; see the CLASSRUN-1 effect below.)
  const startCount = typeof initialRun.athletes_present === 'number' ? String(initialRun.athletes_present) : '';
  const [athletesPresent, setAthletesPresent] = useState(startCount);
  // Once the coach types in the box (or stated a count at start), the marks no longer fill it.
  const [athletesPresentTyped, setAthletesPresentTyped] = useState(startCount !== '');
  // Whether the number in the box is the marks as last read; a failed read makes it unknown.
  const [marksKnown, setMarksKnown] = useState(false);
  // The marks here, as last read: the no-shows offer reads its count again when they change.
  const [athletesPresentMarks, setAthletesPresentMarks] = useState<number | null>(null);
  // The tied class was cancelled since the tie: taps stay on the session (the class line says so).
  const [classCancelled, setClassCancelled] = useState(false);
  // The marks as the server holds them: the no-shows offer reads its count again when they change.
  const presentFromMarks = useCallback((count: number | null) => {
    setAthletesPresentMarks(count);
  }, []);
  // The box is filled in from the marks with the taps still waiting on this page applied: they are
  // sent before a finish tapped now, so that finish records the marks standing when it lands (#2182).
  const finishCountFromMarks = useCallback(
    (count: number | null) => {
      setMarksKnown(count !== null);
      if (athletesPresentTyped || count === null) return;
      setAthletesPresent(count > 0 ? String(count) : '');
    },
    [athletesPresentTyped, setAthletesPresent],
  );
  const [resetProtocolUsed, setResetProtocolUsed] = useState(false);
  const [deviationNote, setDeviationNote] = useState('');
  const [whatWorked, setWhatWorked] = useState('');
  const [whatDidNot, setWhatDidNot] = useState('');
  const [settleFieldError, setSettleFieldError] = useState('');
  // LIVESESS-1 PR a: notes kept after End session was refused for someone the levels list had not
  // shown come back here, for this run, to the account that typed them (src/lib/finishNotesKept.ts).
  // A field the coach has typed new text in keeps it: the kept text is shown below the fields as
  // older text instead (OVERWATCH GO on #2705, point 1).
  // earlier: some of the older text was typed here for the run this console had before it took this
  // one over in place (CLASSRUN-1, A-F2); refused: some came back from a refused End session.
  const [olderFor, setOlderFor] = useState<{ runId: string; older: OlderFinishNotes; earlier?: boolean; refused?: boolean }>(
    { runId: initialRun.run_id, older: {} },
  );
  const olderNotes = olderFor.runId === run.run_id ? olderFor.older : {};
  // The older text as last committed, whichever run it is for (the CLASSRUN-1 effect reads the earlier run's).
  const olderForNow = useRef(olderFor);
  const olderFromEarlier = olderFor.runId === run.run_id && olderFor.earlier === true;
  const olderFromRefused = olderFor.runId === run.run_id && olderFor.refused === true;
  // The older text is shown only while the queue has confirmed who is signed in (reviewer B, finding 1).
  const [accountConfirmed, setAccountConfirmed] = useState(saveQueueAccountConfirmed);
  const olderHeld = FINISH_NOTE_FIELDS.filter((field) => (olderNotes[field] ?? '') !== '');
  const olderShown = accountConfirmed ? olderHeld : [];
  useEffect(() => {
    notesNow.current = { deviation_note: deviationNote, what_worked: whatWorked, what_did_not: whatDidNot };
    olderNow.current = olderNotes;
    olderForNow.current = olderFor;
  });
  // The log panel for the next person: what the last one picked and said, the lists read for them (the
  // decisions with the fields' own key), what they logged, and any words left there.
  const logPanelEmptied = useRef(false);
  const emptyLogPanel = useCallback((dropped: boolean) => {
    // Emptied and not loaded since (a second drop while nobody is confirmed): nobody has used it, and
    // what it says of the tap it refused stays.
    if (logPanelEmptied.current) return;
    logPanelEmptied.current = true;
    logPanelEpoch.current += 1;
    // With no drop it may be the same coach: an outcome they were told, or still wait for, is not
    // taken away without a word. The line names nobody.
    const waited = logSending.current;
    const told = logToldOf.current;
    logSending.current = false;
    logToldOf.current = false;
    // LOG_UNCHECKED names nobody either, and may not have been seen yet: it stays.
    setLogError((words) => (words === LOG_UNCHECKED ? words : !dropped && (waited || (told && words !== '')) ? LOG_BEFORE_KNOWN : ''));
    setLogAccount(null);
    setLogAthletes([]);
    setLogAthletesState('loading');
    setLogProtocols([]);
    setLogProtocolsState('loading');
    setLogAthleteId('');
    setLogProtocolId('');
    setLogStart(START_UNANSWERED);
    setLogBusy(false);
    setLoggedInterventions([]);
    setRunLogs((current) => ({ ...current, failed: false, items: [] }));
  }, []);
  // A drop (a sign-out, another account, a 401): once kept notes have been in this form, the three
  // fields and the older text go, so the next person sees none of them and their End session sends none.
  useEffect(() => {
    let seen = saveQueueGeneration();
    return subscribeSaveQueue(() => {
      setAccountConfirmed(saveQueueAccountConfirmed());
      const confirmed = saveQueueAccountConfirmed();
      if (saveQueueAccountInDoubt() && !saveQueueHoldsAccount()) usedUnnamed.current = true;
      setLogInDoubt(saveQueueAccountInDoubt());
      const dropped = saveQueueGeneration() !== seen;
      if (dropped || (confirmed && usedUnnamed.current)) emptyLogPanel(dropped);
      if (confirmed) {
        usedUnnamed.current = false;
        if (logPanelEmptied.current) {
          logPanelEmptied.current = false;
          logLoads.current += 1;
          setLogAccount(logLoads.current);
        }
      }
      if (!dropped) return;
      seen = saveQueueGeneration();
      if (!notesInForm.current) return;
      notesInForm.current = false;
      notesNow.current = NO_NOTES;
      olderNow.current = {};
      setDeviationNote('');
      setWhatWorked('');
      setWhatDidNot('');
      setOlderFor((current) => ({ runId: current.runId, older: {} }));
    });
  }, [emptyLogPanel]);
  // CLASSRUN-1 (A-F2; App Overwatch's ruling in the wave 3 brief): another run taken over in place
  // starts its finish form fresh. The numbers go back to the new run's own (blocks completed empty,
  // athletes present as that run stated it at start or empty for the marks to fill, reset unticked).
  // Typed notes are neither thrown away nor sent with the new run: they leave the fields and show as
  // the earlier session's in the older-notes place (#2705), for the coach to copy back or clear. They
  // are in this form now, so a drop (a sign-out, another account) clears them as it clears kept notes.
  // Declared before the kept-notes effect, so it runs first: notes the new run already has kept come
  // back into the emptied fields as its own, not as the earlier session's (reviewer B on #2719).
  const formRunId = useRef(initialRun.run_id);
  useEffect(() => {
    if (formRunId.current === run.run_id) return;
    formRunId.current = run.run_id;
    // A start said for work in the earlier session is not this one's.
    setLogStart(START_UNANSWERED);
    const runId = run.run_id;
    const typed = notesNow.current;
    const stated = typeof run.athletes_present === 'number' ? String(run.athletes_present) : '';
    setBlocksCompleted('');
    setAthletesPresent(stated);
    setAthletesPresentTyped(stated !== '');
    setMarksKnown(false);
    setResetProtocolUsed(false);
    setSettleFieldError('');
    // The new run's own older text, if any, then the earlier run's, then what was typed. Older text
    // alone (nothing typed) is carried too, so it never goes without a word (reviewer A on #2719).
    const last = olderForNow.current;
    const earlierOlder = last.runId === runId ? {} : last.older;
    const nothingTyped = FINISH_NOTE_FIELDS.every((field) => typed[field].trim() === '');
    if (nothingTyped && FINISH_NOTE_FIELDS.every((field) => (earlierOlder[field] ?? '').trim() === '')) return;
    notesInForm.current = true;
    if (!nothingTyped) {
      setDeviationNote('');
      setWhatWorked('');
      setWhatDidNot('');
    }
    const older: Partial<Record<FinishNoteField, string>> = last.runId === runId ? { ...last.older } : {};
    for (const field of FINISH_NOTE_FIELDS) {
      if (earlierOlder[field]) older[field] = withOlder(older[field], earlierOlder[field] as string);
      older[field] = withOlder(older[field], typed[field]);
      if (older[field] === '') delete older[field];
    }
    setOlderFor({ runId, older, earlier: true, refused: last.runId === runId && last.refused });
    // What the form holds from now, at once, as the kept-notes effect does (reviewer A on #2705, finding 2):
    // the kept-notes effect, next, puts any notes kept for this run into the emptied fields.
    notesNow.current = NO_NOTES;
    olderNow.current = older;
  }, [run.run_id, run.athletes_present]);
  useEffect(() => {
    const runId = run.run_id;
    // The kept notes last put in the form, so the same ones are not put back again.
    let taken: KeptFinishNotes | null = null;
    const setters: Record<FinishNoteField, (value: string) => void> = {
      deviation_note: setDeviationNote,
      what_worked: setWhatWorked,
      what_did_not: setWhatDidNot,
    };
    const take = () => {
      const kept = finishNotesFor(runId);
      if (!kept || (taken && kept.notes === taken.notes && kept.older === taken.older)) return;
      taken = kept;
      notesInForm.current = true;
      const now = notesNow.current;
      const next: Record<FinishNoteField, string> = { ...now };
      const older: Partial<Record<FinishNoteField, string>> = { ...olderNow.current };
      let changed = false;
      for (const field of FINISH_NOTE_FIELDS) {
        const text = kept.notes[field];
        if (kept.older[field]) older[field] = withOlder(older[field], kept.older[field] as string);
        if (text.trim() === '' || text.trim() === now[field].trim()) continue;
        changed = true;
        if (now[field].trim() === '') {
          next[field] = text;
          setters[field](text);
        } else {
          older[field] = withOlder(older[field], text);
        }
      }
      const olderChanged = FINISH_NOTE_FIELDS.some((field) => (older[field] ?? '') !== (olderNow.current[field] ?? ''));
      // What the form holds from now, at once: a cleanup before the next commit (a strict-mode
      // remount, a quick unmount) keeps these, not the empty form (reviewer A, finding 2).
      notesNow.current = next;
      olderNow.current = older;
      if (olderChanged) {
        setOlderFor((current) => ({ runId, older, earlier: current.runId === runId && current.earlier, refused: true }));
      }
      if (changed || olderChanged) setSettleOpen(true);
    };
    take();
    const offNotes = subscribeFinishNotes(take);
    return () => {
      offNotes();
      // Leaving the page: what the form holds now is kept in place of what was kept (emptied: forgotten).
      updateFinishNotes(runId, notesNow.current, olderNow.current);
    };
  }, [run.run_id]);

  // SP-14 (lane SP14): the contact levels chosen in the panel (kept while it closes and opens again),
  // and who is marked here as the screen's own list shows it (SessionRunPresence, waiting taps
  // applied). Both belong to the run they were made on: a run swapped in by a resync starts at "Not
  // set", and its list is 'reading' until its own list reports.
  const [levelChoicesFor, setLevelChoicesFor] = useState<{ runId: string; choices: ContactLevelChoices }>(
    { runId: initialRun.run_id, choices: NO_CHOICES },
  );
  const levelChoices = levelChoicesFor.runId === run.run_id ? levelChoicesFor.choices : NO_CHOICES;
  const setLevelChoices = useCallback(
    (choices: ContactLevelChoices) => setLevelChoicesFor({ runId: run.run_id, choices }),
    [run.run_id],
  );
  const [markedFor, setMarkedFor] = useState<{ runId: string; marked: MarkedHere }>(
    { runId: initialRun.run_id, marked: 'reading' },
  );
  const markedHere: MarkedHere = markedFor.runId === run.run_id ? markedFor.marked : 'reading';
  const markedFromPresence = useCallback(
    (marked: MarkedHere) => setMarkedFor({ runId: run.run_id, marked }),
    [run.run_id],
  );

  // LIVECLASS-1: WHEN THE TABLET WAKES (OVERWATCH GO on #2783, answer 2). The clock is drawn again at
  // once, without waiting for a read, and the run is read again through the house hook (the read on
  // mount is skipped: the console opened with the run it was handed). A read older than an answer
  // applied since it started is dropped. This run: its answer is taken. Another run or none: the
  // screen's own path, unless something here would be lost (a typed finish field, or anything kept
  // still waiting); then the console stays, the clock stops, and one line says so. A finish in hand,
  // or a run settled here: the read changes nothing, and the finish's own answer says how it ended.
  const formHoldsTyping = deviationNote.trim() !== '' || whatWorked.trim() !== '' || whatDidNot.trim() !== ''
    || blocksCompleted.trim() !== ''
    // A count stated at Start is the run's own, not typed here (reviewer A).
    || (athletesPresentTyped && athletesPresent.trim() !== '' && athletesPresent.trim() !== String(run.athletes_present ?? ''))
    || resetProtocolUsed || ticksTouched || olderHeld.length > 0
    || levelChoices.session !== null || Object.values(levelChoices.own).some((level) => level !== null);
  const wakeState = useRef({ formHoldsTyping, finishInHand, showOtherLiveRun });
  useEffect(() => {
    wakeState.current = { formHoldsTyping, finishInHand, showOtherLiveRun };
    holdsTypingNow.current = formHoldsTyping;
  });
  const wakeReads = useRef(0);
  const readRunOnReturn = useCallback(async (signal: AbortSignal) => {
    if (!clockStoppedNow.current) setDisplaySeconds(clockNow());
    wakeReads.current += 1;
    if (wakeReads.current === 1) return;
    const inHand = () => settledHere.current || finishAskedNow.current || wakeState.current.finishInHand;
    if (inHand()) return;
    const answersBefore = serverAnswers.current;
    // A deadline on the whole read: a read that hangs is an unreadable one.
    const deadline = new AbortController();
    const stop = () => deadline.abort();
    signal.addEventListener('abort', stop);
    const timer = setTimeout(stop, 10_000);
    const live = await readLiveRun(deadline.signal);
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    if (signal.aborted || live === 'unreadable' || inHand()) return;
    if (serverAnswers.current !== answersBefore) return;
    if (live && live.run_id === runIdNow.current) {
      applyServerRun(live);
      return;
    }
    if (wakeState.current.formHoldsTyping || !queueIdle()) {
      // Words kept behind a closed End session form are shown: the line says to copy them, and
      // "End session..." sits in the locked group (OVERWATCH comment 7701250290 on #2783).
      if (wakeState.current.formHoldsTyping) setSettleOpen(true);
      setNotLiveFor(runIdNow.current);
      return;
    }
    wakeState.current.showOtherLiveRun(live);
  }, [applyServerRun, clockNow, readLiveRun, setNotLiveFor]);
  useRereadOnReturn(readRunOnReturn);

  // While not live: every control below the header that would send something for this run does
  // nothing (one group, aria-disabled, described by the line). Taps and changes are stopped before
  // they reach a control; text can still be selected and copied. "Close this screen" sits outside it.
  const notLiveHere = notLiveFor === run.run_id;
  const notLiveLineId = useId();
  const [queueWaiting, setQueueWaiting] = useState(() => !queueIdle());
  useEffect(() => subscribeSaveQueue(() => setQueueWaiting(!queueIdle())), []);
  const notLiveWords = formHoldsTyping ? RUN_NOT_LIVE_TYPED : queueWaiting ? RUN_NOT_LIVE_TAPS : RUN_NOT_LIVE;
  const stopWhenNotLive = (event: SyntheticEvent) => {
    if (notLiveNow.current !== runIdNow.current) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const closing = useRef(false);
  const closeScreen = async () => {
    if (closing.current) return;
    closing.current = true;
    setCloseState('reading');
    // A deadline on the whole read, its body included: a read that hangs is an unreadable one.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 10_000);
    const live = await readLiveRun(deadline.signal);
    clearTimeout(timer);
    closing.current = false;
    if (live === 'unreadable') {
      setCloseState('unread');
      return;
    }
    setCloseState('idle');
    if (live && live.run_id === runIdNow.current) applyServerRun(live);
    else showOtherLiveRun(live, true);
  };

  function finishBody(runState: 'completed' | 'abandoned'): Record<string, unknown> | null {
    const body: Record<string, unknown> = { action: 'finish', run_state: runState };
    // Optional numbers: empty means "not stated" and is simply not sent --
    // never coerced to 0, which would record an empty room nobody counted.
    // Ticked blocks when the plan is on screen; the count is then theirs, so no typed count is sent.
    // Abandoned with the ticks untouched sends neither: the blocks stay unstated, as before ticks.
    if (tickBlocks && (runState === 'completed' || ticksTouched)) {
      body.blocks_done = blocksDone;
      const keptOnly = blocksDone.filter((id) => movesKept.includes(id) && !reached.includes(id) && !changes.added.includes(id));
      if (keptOnly.length > 0) keptOnlyBlocks.current.set(body, keptOnly);
    }
    for (const [field, raw] of [
      ['blocks_completed', tickBlocks ? '' : blocksCompleted],
      ['athletes_present', athletesPresent],
    ] as const) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const value = Number(trimmed);
      if (!Number.isInteger(value) || value < 0) {
        setSettleFieldError(`${field === 'blocks_completed' ? 'Blocks completed' : 'Athletes present'} must be a whole number.`);
        return null;
      }
      body[field] = value;
    }
    if (resetProtocolUsed) body.reset_protocol_used = true;
    if (deviationNote.trim() !== '') body.deviation_note = deviationNote.trim();
    if (whatWorked.trim() !== '') body.what_worked = whatWorked.trim();
    if (whatDidNot.trim() !== '') body.what_did_not = whatDidNot.trim();
    // Each level field only when something is set: with everything at "Not set" this is today's body.
    Object.assign(body, contactLevelsBody(levelChoices, markedHere));
    // After a refusal for someone the list had not shown, a list that cannot be read now does not let
    // the finish go unchecked: it says again who the list last showed, so the server checks it.
    const last = lastShown.current?.runId === run.run_id ? lastShown.current.ids : null;
    if (body.levels_shown === undefined && shownOwedFor.current === run.run_id && last !== null) body.levels_shown = last;
    if (Array.isArray(body.levels_shown)) lastShown.current = { runId: run.run_id, ids: body.levels_shown as string[] };
    return body;
  }

  async function settle(runState: 'completed' | 'abandoned') {
    setSettleFieldError('');
    const body = finishBody(runState);
    if (!body) return;
    finishNames.current = typeof markedHere === 'string'
      ? {}
      : Object.fromEntries(markedHere.map((athlete) => [athlete.athlete_id, athlete.full_name]));
    finishGeneration.current = saveQueueGeneration();
    // Sent once (not kept), the notes are tied to an account only if the queue had confirmed it now.
    finishTied.current = saveQueueAccountConfirmed();
    await mutateRun(body, `finish-${runState}`);
  }

  return (
    // Look B (OD-2026-10-17-011, carried to the coach's screen by lane L39 PR 3): the console is a
    // board in the wall-board kit's frame, its top row the coach's tiles, its controls brass plates.
    // The kit's rules are `.ge-wallboard .ge-frame`, so the scope is the wrapper, not the board.
    <div className="ge-wallboard">
    <section aria-label="Live session delivery" className="ge-scripts-live ge-frame coach-live rounded-[var(--r-lg)] p-[var(--s5)]">
      <div className="flex flex-wrap items-baseline justify-between gap-[var(--s3)]">
        <div>
          <p className="t-eyebrow">Delivering now</p>
          <h2 className="t-command mt-[var(--s2)] text-[length:var(--t-xl)]">
            {isPlain ? 'Plain session' : detail ? detail.name : 'Session in progress'}
          </h2>
          {!isPlain && (
            <p className="t-body mt-[var(--s2)] text-[color:var(--bone-400)]">
              This session follows the plan as it was when the session started (version {run.script_version}).
            </p>
          )}
          {!isPlain && detail && detail.version !== run.script_version && (
            <p className="mt-[var(--s2)] text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
              The plan below is version {detail.version}; this session pinned version {run.script_version} at start.
            </p>
          )}
        </div>
        <div className="text-right">
          <p aria-label="Elapsed delivery time" className="font-mono text-[length:var(--t-2xl)] font-black text-[color:var(--bone-100)]">
            {formatElapsed(displaySeconds)}
          </p>
          {notLiveHere ? (
            // Not RUNNING: the server says it is not live. Only "Close this screen" acts.
            <div data-testid="run-not-live-here" className="space-y-[var(--s2)]">
              <p id={notLiveLineId} role="status" className="t-body text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {notLiveWords}
              </p>
              <button type="button" className="btn" aria-disabled={closeState === 'reading' || undefined} onClick={() => void closeScreen()}>
                Close this screen
              </button>
              {closeState === 'unread' && <p role="alert" className="t-body text-[length:var(--t-md)]">{RUN_NOT_LIVE_CLOSE_UNREAD}</p>}
            </div>
          ) : run.is_paused ? (
            <span className="badge badge--restricted"><i>▲</i>PAUSED</span>
          ) : (
            <span className="badge badge--cleared"><i>✓</i>RUNNING</span>
          )}
        </div>
      </div>

      <div
        role={notLiveHere ? 'group' : undefined}
        aria-disabled={notLiveHere || undefined}
        aria-describedby={notLiveHere ? notLiveLineId : undefined}
        onClickCapture={stopWhenNotLive}
        onChangeCapture={stopWhenNotLive}
      >
      {/* The top row: attendance, need attention, athlete pain reports and the SHADOW queue, counts only. */}
      <CoachLiveTiles painFeed={painFeed} />

      {/* The floor controls: big, few, and above the fold. */}
      <div className="coach-live-controls mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
        <button
          type="button"
          onClick={() => void mutateRun({ action: asked.is_paused ? 'resume' : 'pause' }, 'pause-resume')}
          disabled={controlsLocked}
          aria-describedby={asked.is_paused !== run.is_paused ? askedLineId : undefined}
          className="btn px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {asked.is_paused ? 'Resume session' : 'Pause session'}
        </button>
        {!isPlain && (
        <>
        <button
          type="button"
          onClick={() => previousBlock && void mutateRun(advanceBody(previousBlock.block_id, asked.current_block_id ?? null), 'advance')}
          disabled={controlsLocked || !previousBlock}
          aria-describedby={asked.current_block_id !== run.current_block_id ? askedLineId : undefined}
          className="btn btn--ghost px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          Previous block
        </button>
        <button
          type="button"
          onClick={() => nextBlock && void mutateRun(advanceBody(nextBlock.block_id, asked.current_block_id ?? null), 'advance')}
          disabled={controlsLocked || !nextBlock}
          aria-describedby={asked.current_block_id !== run.current_block_id ? askedLineId : undefined}
          className="btn btn--ghost px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          Next block
        </button>
        </>
        )}
      </div>

      {/* Mounted always, so a screen reader announces the line when it fills. */}
      <p
        id={askedLineId}
        role="status"
        className={askedNotSaved.length > 0 ? 't-body mt-[var(--s2)] text-[length:var(--t-md)]' : 'sr-only'}
      >
        {askedNotSaved.length > 0
          ? `Not saved yet: ${askedNotSaved.join('; ')}. The buttons follow what you asked; the session shown is what the server last showed.`
          : ''}
      </p>

      {/* The coach's "Allow on a TV" switch (Overwatch's 6a ruling; Q2 = A). Off by default on
          every run: a private lesson stays off the gym wall unless the coach allows it. The button
          sends the value it wants, not "toggle", so a retried tap cannot flip it back; its state is
          the server's, in words beside it, not colour alone. The switch puts nothing on a TV: the
          coach sends the session from Gym TVs below (GymTvPanel), which refuses while it is off.
          The status beside it is the TVs' own answer, never the switch's. */}
      <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
        <button
          type="button"
          role="switch"
          aria-checked={asked.show_on_wall}
          aria-describedby={asked.show_on_wall !== run.show_on_wall ? askedLineId : undefined}
          onClick={() => void mutateRun({ action: 'show_on_wall', show: !asked.show_on_wall }, 'show-on-wall')}
          disabled={controlsLocked}
          className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
        >
          Allow on a TV
        </button>
        {/* The switch's state in words, in sentence case: an upper-case "ON" beside "Allow on a TV"
            would read as the TV status. aria-checked already says it to a screen reader. */}
        <span aria-hidden="true" className="t-body text-[color:var(--bone-200)]">
          {asked.show_on_wall ? 'On' : 'Off'}{asked.show_on_wall !== run.show_on_wall ? ' (not saved yet)' : ''}
        </span>
        {tvStatus.on ? (
          <span className="badge badge--cleared"><i aria-hidden="true">✓</i>{tvStatus.text}</span>
        ) : (
          // Unknown is not drawn like a known "not on a TV": its own glyph, and its words.
          <span className="badge badge--filed"><i aria-hidden="true">{tvRead.state === 'loaded' ? '—' : '?'}</i>{tvStatus.text}</span>
        )}
        {tvReadAt && <span className="t-data text-[color:var(--bone-400)]">as of {tvReadAt.toLowerCase()}</span>}
        <p className="t-data text-[color:var(--bone-400)]">
          With this on, send the session to a gym TV from Gym TVs below.
        </p>
      </div>

      {/* The class this session runs (D4), near the top: tied, a "here" tap also goes on its register. */}
      <SessionRunClass
        key={`class-${run.run_id}`}
        runId={run.run_id}
        classId={run.class_id ?? null}
        onClassChange={(classId) => setRun((current) => ({ ...current, class_id: classId }))}
        onRunNotLive={() => void resyncAfterNotLive()}
        onClassCancelled={setClassCancelled}
        isFinishWaiting={isFinishWaiting}
      />

      {/* The round clock (WO-N1-03): its own row and its own route, so a refused timer action never
          reads as a refused session action. Keyed by run: a run taken over in place reads its own timer
          and revision, never the earlier run's (CLASSRUN-1). */}
      <div className="coach-live-timer">
        <RoundTimerControls key={run.run_id} runId={run.run_id} onRunNotLive={() => void resyncAfterNotLive()} />
      </div>

      {actionError && (
        <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
          {actionError}
        </p>
      )}

      {/* The plan, current block first-class. A plain session has none. */}
      {!isPlain && detailState === 'loading' && (
        <p className="t-body mt-[var(--s4)] text-[color:var(--bone-300)]">Loading the plan...</p>
      )}

      {!isPlain && detailState === 'unavailable' && (
        <div className="mt-[var(--s4)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
          <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
            The plan for this session could not be loaded, so its blocks cannot be shown or
            navigated. The session itself is still live -- pausing, resuming and ending it still work.
          </p>
          <button
            type="button"
            onClick={() => {
              setDetailRead({ scriptId, state: 'loading', detail: null });
              void loadDetail();
            }}
            className="btn btn--ghost mt-[var(--s3)]"
          >
            Retry loading the plan
          </button>
        </div>
      )}

      {!isPlain && detailState === 'loaded' && (
        <>
          {currentBlock ? (
            <div className="mt-[var(--s4)] rounded-[var(--r-lg)] border-2 border-[color:var(--brass-700)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="t-label">Current block</p>
              <div className="mt-[var(--s2)] flex flex-wrap items-baseline gap-[var(--s3)]">
                <span className="plaque">{stepMinutesWords(currentBlock, unsetPlan)}</span>
                <h3 className="t-command text-[length:var(--t-lg)]">{currentBlock.block_label}</h3>
                {NOTABLE_KINDS[currentBlock.block_kind] && (
                  <span className="t-label">{NOTABLE_KINDS[currentBlock.block_kind]}</span>
                )}
                {currentBlock.scale_level && <span className="t-label">Scale {currentBlock.scale_level}</span>}
              </div>
              {blockCoachingLines(
                currentBlock,
                currentNeedsDrill ? drillTexts.get(currentBlock.drill_id as string) ?? { state: 'loading' } : null,
              ).map((line) => (
                <p key={`${currentBlock.block_id}-${line.label}`} className="t-body mt-[var(--s2)] text-[color:var(--bone-200)]">
                  <span className="t-label">{line.label}: </span>
                  {line.value}
                  {/* OW25-57: the per-field AI-draft mark, for coaches and admins (the only roles this console renders for). */}
                  {line.fromDrill && line.draft === true && (
                    <>
                      {' '}
                      <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>
                    </>
                  )}
                  {line.fromDrill && line.draft === null && (
                    <>
                      {' '}
                      <span className="t-muted">({DRAFT_NOT_CHECKED})</span>
                    </>
                  )}
                </p>
              ))}
              {currentBlock.drill_id !== null && (
                <div className="mt-[var(--s3)]">
                  <button
                    type="button"
                    id={`live-block-instructions-${currentBlock.block_id}`}
                    className="btn btn--ghost"
                    aria-expanded={drillOpen}
                    aria-label={`${drillOpen ? 'Hide' : 'View'} instructions: ${currentBlock.block_label}`}
                    onClick={() => toggleDrill(currentBlock)}
                  >
                    {drillOpen ? 'Hide instructions' : 'View instructions'}
                  </button>
                  {drillOpen && (
                    <CoachInstructionPanel
                      loading={drill.loading}
                      failed={drill.failed}
                      opened={drill.opened}
                      chosenScale={currentBlock.scale_level}
                    />
                  )}
                </div>
              )}
            </div>
          ) : (
            <p className="mt-[var(--s4)] text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
              The session&apos;s current block is not in the plan shown below. Pick a block to move
              the session onto it.
            </p>
          )}

          <h3 className="t-label mt-[var(--s5)]">All blocks, in running order</h3>
          <ol className="mt-[var(--s3)] flex flex-col gap-[var(--s2)]">
            {blocks.map((block, index) => {
              const isCurrent = block.block_id === run.current_block_id;
              return (
                <li
                  key={block.block_id}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`flex flex-wrap items-center justify-between gap-[var(--s3)] rounded-[var(--r-md)] border p-[var(--s3)] ${
                    isCurrent
                      ? 'border-[color:var(--brass-700)] bg-[rgb(var(--brass-400-rgb)_/_.10)]'
                      : 'border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)]'
                  }`}
                >
                  <div className="flex flex-wrap items-baseline gap-[var(--s3)]">
                    <span className="plaque">{stepMinutesWords(block, unsetPlan)}</span>
                    {blockKindWord(block.block_kind) && (
                      <span className="coach-live-kind">
                        <span className="ge-pictogram">
                          <BlockKindIcon kind={block.block_kind} />
                        </span>
                        <span className="t-label">{blockKindWord(block.block_kind)}</span>
                      </span>
                    )}
                    <span className="t-body text-[color:var(--bone-200)]">{block.block_label}</span>
                    {isCurrent && <span className="t-label text-[color:var(--brass-300)]">Current</span>}
                    {!isCurrent && currentIndex >= 0 && (
                      <span className="t-label text-[color:var(--bone-400)]">
                        {index < currentIndex ? 'Earlier' : 'Upcoming'}
                      </span>
                    )}
                  </div>
                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => void mutateRun(advanceBody(block.block_id, asked.current_block_id ?? null), 'advance')}
                      disabled={controlsLocked}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Go to this block
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}

      {/* Keyed by run: a run swapped in by a resync starts its own list, never the old run's. */}
      <SessionRunPresence
        key={run.run_id}
        runId={run.run_id}
        tied={Boolean(run.class_id) && !classCancelled}
        classId={run.class_id ?? null}
        onPresentCount={presentFromMarks}
        onCountForFinish={finishCountFromMarks}
        onMarkedForFinish={markedFromPresence}
        onRunNotLive={() => void resyncAfterNotLive()}
        isFinishWaiting={isFinishWaiting}
        rereadKey={presenceReread}
      />

      {/* Logging an intervention against THIS run. A protocol run once here is
          tied to the run in progress via session_run_id -- the same link
          startExecution has always accepted, just never had a caller for
          during a live session. Closing out adherence and actual exposure
          still happens on the execution ledger; this only starts the link. */}
      <div className="mt-[var(--s6)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]">
        {!logOpen ? (
          <button type="button" onClick={() => setLogOpen(true)} className="btn btn--ghost">
            Log an intervention...
          </button>
        ) : (
          <div className="space-y-[var(--s3)]">
            <p className="t-label">Log an intervention delivered in this session</p>
            <p className="t-body text-[color:var(--bone-300)]">
              This ties the execution to the session run in progress. Adherence, actual exposure
              and close-out are recorded afterward on The Work.
            </p>

            {(logAccount === null || logInDoubt) && (
              <p role="status" className="t-body text-[length:var(--t-md)]">
                This page is checking who is signed in. The lists load once it knows. If they do not, press Done logging and open this again.
              </p>
            )}
            {/* Hidden, not taken out: the same account finds a half-typed time as it was, and nothing is read twice. */}
            <div hidden={logInDoubt} className="space-y-[var(--s3)]">
            {logAthletesState === 'unavailable' || logProtocolsState === 'unavailable' ? (
              <p role="alert" className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {logAthletesState === 'unavailable' && logProtocolsState === 'unavailable'
                  ? 'The athlete roster and the protocol list could not be loaded, so nothing can be logged from here.'
                  : logAthletesState === 'unavailable'
                    ? 'The athlete roster could not be loaded, so nothing can be logged from here.'
                    : 'The protocol list could not be loaded, so nothing can be logged from here.'}
              </p>
            ) : (
              <div className="grid items-end gap-[var(--s3)] sm:grid-cols-2">
                <label className="field">
                  <span className="t-label">Athlete</span>
                  <select
                    className="select"
                    value={logAthleteId}
                    onChange={(event) => {
                      setLogAthleteId(event.target.value);
                      setLogProtocolId('');
                      setLogStart((current) => ({ ...current, decisionId: '' }));
                    }}
                    disabled={logAthletesState === 'loading'}
                  >
                    <option value="">Choose an athlete</option>
                    {logAthletes.map((athlete) => (
                      <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="t-label">Protocol</span>
                  <select
                    className="select"
                    value={logProtocolId}
                    onChange={(event) => setLogProtocolId(event.target.value)}
                    disabled={logProtocolsState === 'loading'}
                  >
                    <option value="">Select a protocol...</option>
                    {availableProtocols.map((protocol) => (
                      <option key={protocol.protocol_id} value={protocol.protocol_id}>
                        {protocol.title} (v{protocol.version})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {logAthletesState !== 'unavailable' && logProtocolsState !== 'unavailable' && (
              <div className="grid grid-cols-1 items-end gap-[var(--s3)] md:grid-cols-2 [&>*]:min-w-0">
                <InterventionStartFields key={logAccount} idPrefix="log" floor athleteId={logAthleteId} value={logStart} onChange={setLogStart} />
              </div>
            )}

            {logError && (
              <p role="alert" className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {logError}
              </p>
            )}
            <p role="status" className={logsWaitingCount > 0 ? 't-body text-[length:var(--t-md)]' : 'sr-only'}>
              {logsWaitingCount === 0
                ? ''
                : `${logsWaitingCount === 1 ? 'One intervention is' : `${logsWaitingCount} interventions are`} not saved yet. This page keeps sending ${logsWaitingCount === 1 ? 'it' : 'them'} while it stays open.`}
            </p>

            {loggedHere.length > 0 && (
              <ul className="space-y-[var(--s2)]">
                {loggedHere.map((item) => (
                  <li key={item.execution_id} className="flex flex-wrap items-center gap-[var(--s3)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s2)]">
                    <span className="badge badge--cleared"><i aria-hidden="true">✓</i>logged</span>
                    <span className="t-body text-[color:var(--bone-200)]">{item.protocol_title}</span>
                    <span className="t-data">{item.athlete_name}</span>
                  </li>
                ))}
              </ul>
            )}
            {runLogsUnread && (
              <p role="status" data-testid="run-logs-unread" className="t-body text-[length:var(--t-md)]">{RUN_LOGS_UNREAD}</p>
            )}
            </div>

            {/* The log is locked while a finish is in hand, as the run actions are: a log made now would be
                sent after the finish, onto a session that has ended (Codex P2 on #2178). Once the finish is
                kept, the lock is described by the line of the finish, with no words of its own (rounds 20
                and 21, reviewer B). No apostrophes here: a source-scanning suite tracks quotes. */}
            <div className="flex flex-wrap gap-[var(--s3)]">
              <button
                type="button"
                onClick={() => void logIntervention()}
                disabled={logBusy || logInDoubt || finishInHand || logAthletesState !== 'loaded' || logProtocolsState !== 'loaded'}
                aria-describedby={finishKept ? finishLineId : undefined}
                className="btn disabled:cursor-not-allowed disabled:opacity-60"
              >
                {logBusy ? 'Logging...' : 'Log intervention'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setLogOpen(false);
                  // While the panel is hidden its words have not been seen: they, and the answers, wait.
                  if (logInDoubt) return;
                  setLogError('');
                  setLogStart(START_UNANSWERED);
                }}
                disabled={logBusy}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
              >
                Done logging
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Ending the session. */}
      <div className="mt-[var(--s6)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s4)]">
        {!settleOpen ? (
          <button type="button" onClick={() => setSettleOpen(true)} className="btn btn--ghost">
            End session...
          </button>
        ) : (
          <div className="space-y-[var(--s3)]">
            <p className="t-label">End this session</p>
            <p className="t-body text-[color:var(--bone-300)]">
              Completed means the delivery finished as a session. Abandoned means it ended without
              being completed -- both are kept as the record of tonight. Every field below is
              optional.
            </p>
            {/* Tied to a class: the one-tap no-shows offer (OD-2026-10-21-004 ruling 3), never automatic. */}
            {run.class_id && (
              <SessionNoShows
                key={run.run_id}
                runId={run.run_id}
                classId={run.class_id}
                presentCount={athletesPresentMarks}
                onRunNotLive={() => void resyncAfterNotLive()}
                isFinishWaiting={isFinishWaiting}
              />
            )}
            {tickBlocks && (
              <fieldset className="space-y-[var(--s2)]">
                <legend className="t-label">Blocks done</legend>
                <p className="t-body text-[color:var(--bone-300)]">
                  Ticked: the blocks this session reached. Change any that are wrong. {blocksDone.length} of {blocks.length} ticked.
                </p>
                {blocksDone.length < blocks.length && (
                  <button
                    type="button"
                    onClick={tickEveryBlock}
                    disabled={controlsLocked}
                    className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Tick every block
                  </button>
                )}
                <ul className="space-y-[var(--s2)]">
                  {blocks.map((block) => (
                    <li key={block.block_id}>
                      <label className="flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)]">
                        <input
                          type="checkbox"
                          className="h-[var(--s5)] w-[var(--s5)]"
                          checked={ticked.includes(block.block_id)}
                          onChange={() => { if (!finishInHand) toggleBlockDone(block.block_id); }}
                          aria-disabled={finishInHand || undefined}
                          aria-describedby={finishInHand ? finishLineId : undefined}
                        />
                        <span className="t-body">{`${stepMinutesWords(block, unsetPlan)} · ${block.block_label}`}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            )}
            <div className="grid gap-[var(--s3)] sm:grid-cols-2">
              {/* A plain session has no blocks to count. With the plan on screen the blocks are ticked
                  (below); without it, the typed count as before. */}
              {!isPlain && !tickBlocks && (
                <label className="field">
                  <span className="t-label">Blocks completed</span>
                  <input
                    value={blocksCompleted}
                    onChange={(event) => setBlocksCompleted(event.target.value)}
                    inputMode="numeric"
                    className="input"
                    {...fieldLock}
                  />
                </label>
              )}
              <div>
                <label className="field">
                  <span className="t-label">Athletes present</span>
                  <input
                    value={athletesPresent}
                    onChange={(event) => { setAthletesPresentTyped(true); setAthletesPresent(event.target.value); }}
                    inputMode="numeric"
                    className="input"
                    readOnly={finishInHand}
                    aria-describedby={[
                      !athletesPresentTyped && marksKnown && athletesPresent !== '' ? 'athletes-present-from-marks' : null,
                      finishInHand ? finishLineId : null,
                    ].filter(Boolean).join(' ') || undefined}
                  />
                </label>
                {!athletesPresentTyped && marksKnown && athletesPresent !== '' && (
                  <p id="athletes-present-from-marks" className="t-body mt-[var(--s1)] text-[color:var(--bone-400)]" style={{ fontSize: 'var(--t-xs)' }}>
                    Filled in from the athletes marked here. Change it if your count is different.
                  </p>
                )}
              </div>
            </div>
            {notShown !== null && (
              <p role="alert" data-testid="levels-not-shown" className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {notShownWords(notShown, markedHere)}
              </p>
            )}
            <SessionContactLevels
              marked={markedHere}
              choices={levelChoices}
              onChoices={setLevelChoices}
              lockedBy={finishInHand ? finishLineId : undefined}
            />
            <label className="inline-flex min-h-[var(--tap)] items-center gap-[var(--s2)]">
              <input
                type="checkbox"
                checked={resetProtocolUsed}
                onChange={(event) => { if (!finishInHand) setResetProtocolUsed(event.target.checked); }}
                aria-disabled={finishInHand || undefined}
                aria-describedby={finishInHand ? finishLineId : undefined}
              />
              <span className="t-label">Reset protocol was used</span>
            </label>
            <label className="field">
              <span className="t-label">Deviation from the plan</span>
              <textarea
                value={deviationNote}
                onChange={(event) => setDeviationNote(event.target.value)}
                className="textarea min-h-[56px]"
                {...fieldLock}
              />
            </label>
            <label className="field">
              <span className="t-label">What worked</span>
              <textarea
                value={whatWorked}
                onChange={(event) => setWhatWorked(event.target.value)}
                className="textarea min-h-[56px]"
                {...fieldLock}
              />
            </label>
            <label className="field">
              <span className="t-label">What did not</span>
              <textarea
                value={whatDidNot}
                onChange={(event) => setWhatDidNot(event.target.value)}
                className="textarea min-h-[56px]"
                {...fieldLock}
              />
            </label>
            {olderShown.length > 0 && (
              <div data-testid="older-finish-notes" role="status" className="space-y-[var(--s2)]">
                {(olderFromRefused || !olderFromEarlier) && <p className="t-body text-[length:var(--t-md)]">{OLDER_NOTES_WORDS}</p>}
                {olderFromEarlier && <p className="t-body text-[length:var(--t-md)]">{EARLIER_SESSION_NOTES_WORDS}</p>}
                <dl className="space-y-[var(--s2)]">
                  {olderShown.map((field) => (
                    <div key={field}>
                      <dt className="t-label">{NOTE_LABELS[field]}</dt>
                      <dd className="t-body whitespace-pre-wrap">{olderNotes[field]}</dd>
                    </div>
                  ))}
                </dl>
                <button type="button" onClick={() => setOlderFor({ runId: run.run_id, older: {} })} className="btn btn--ghost">
                  Clear older notes
                </button>
              </div>
            )}
            {!accountConfirmed && olderHeld.length > 0 && (
              <p data-testid="older-finish-notes-held" role="status" className="t-body text-[length:var(--t-md)]">{OLDER_NOTES_HELD_WORDS}</p>
            )}
            {settleFieldError && (
              <p role="alert" className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{settleFieldError}</p>
            )}
            <p id={finishLineId} role="status" className={finishInHand ? 't-body text-[length:var(--t-md)]' : 'sr-only'}>
              {finishKept ? 'Ending this session is not saved yet. This page keeps sending it, and it cannot be taken back. ' : ''}
              {finishInHand && <span data-testid="finish-fields-locked">{FINISH_FIELDS_LOCKED}</span>}
            </p>
            <div className="flex flex-wrap gap-[var(--s3)]">
              <button
                type="button"
                onClick={() => void settle('completed')}
                disabled={controlsLocked}
                className="btn disabled:cursor-not-allowed disabled:opacity-60"
              >
                Record as completed
              </button>
              <button
                type="button"
                onClick={() => void settle('abandoned')}
                disabled={controlsLocked}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
              >
                Record as abandoned
              </button>
              {tickBlocks && !ticksTouched && (
                <p className="t-body w-full text-[color:var(--bone-300)]">
                  Abandoned: the blocks are recorded only if you change a tick.
                </p>
              )}
              <button
                type="button"
                onClick={() => { setSettleOpen(false); setSettleFieldError(''); setNotShown(null); }}
                disabled={controlsLocked}
                className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
              >
                Keep delivering
              </button>
            </div>
          </div>
        )}
      </div>
      </div>
    </section>
    </div>
  );
}
