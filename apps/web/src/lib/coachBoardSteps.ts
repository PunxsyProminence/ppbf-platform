import { humanizeContactLevel } from '@/src/lib/drillPresentation';
import { explainLine, holdsUnsetMinutes, stepMinutesWords } from '@/src/lib/sessionScriptWords';

/**
 * WHAT THE COACH BOARD SAYS ABOUT THE WORKOUT'S STEPS (BOARDCLASS-1 PR b).
 *
 * No markup and no read here: the choice of which workout to show, the words for each state and the
 * lines of steps, so the board can be drawn again in another look and take these as they are. The
 * minutes words are PR a of LIVEMIN-1's (sessionScriptWords.ts), not worked out a second way.
 */

/** The steps of one plan, as GET /api/pilot/session-scripts?script_id= returns them to a coach. */
export interface BoardPlanBlock {
  readonly block_id: string;
  readonly block_label: string;
  readonly start_offset_min: number;
  readonly end_offset_min: number;
  readonly contact_level: string;
  readonly minutes_set?: boolean;
  readonly drill_id?: string | null;
  readonly drill_withdrawn?: boolean;
  readonly what_to_say?: string | null;
  readonly what_to_explain?: string | null;
  readonly what_to_watch?: string | null;
  readonly what_to_fix?: string | null;
}

export interface BoardPlan {
  readonly script_id: string;
  readonly name: string;
  readonly authoring_state: string;
  readonly blocks: readonly BoardPlanBlock[];
}

/** What the board shows steps for. */
export type StepsTarget =
  | { readonly kind: 'none' }
  /** Whether this coach has a session running could not be read: no steps are shown under a guess. */
  | { readonly kind: 'unknown' }
  /** The session this coach is running: its plan (null for a plain session) and its class's title, if known. */
  | { readonly kind: 'live'; readonly scriptId: string | null; readonly classTitle: string | null }
  /** The next class: its newest plan version (null for no workout picked). */
  | { readonly kind: 'class'; readonly scriptId: string | null; readonly classTitle: string };

export type StepsRead =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'notfound' }
  /** `mayBeOld`: a later read failed and this is the last good answer. */
  | { readonly state: 'loaded'; readonly plan: BoardPlan; readonly mayBeOld: boolean };

export const STEP_WORDS = {
  loading: 'Loading the steps...',
  failed: 'The steps could not be loaded.',
  sessionUnknown: 'Whether a session is running could not be checked, so no steps are shown.',
  notFound: 'This workout could not be found.',
  noWorkoutClass: 'No workout picked for this class.',
  startOne: 'Start it with one on Session Plans',
  noWorkoutSession: 'This session has no workout.',
  retiredClass: 'This workout was taken out of use. The class will start without it.',
  noSteps: 'This workout has no steps yet.',
  mayBeOld: 'This may be out of date: the steps could not be read again.',
  sessionMayBeOld: 'This may be out of date: whether a session is running could not be read again.',
  retiredStillRuns: 'This workout was taken out of use. This session still runs it.',
  noNote: 'No note written in the plan for this step.',
  noNoteDrill: 'No note written in the plan for this step. Its drill may have text on the plan page.',
  drillWithdrawn: 'Its drill was withdrawn.',
} as const;

export const SESSION_PLANS_HREF = '/coach/session-scripts';

export interface StepLine {
  readonly id: string;
  readonly name: string;
  /** "You set the time", "No set time", "12 min" or "12-17 min". */
  readonly minutes: string;
  readonly contact: string;
  readonly drillWithdrawn: boolean;
  /** The plan's own words for the step (Say, Explain, Watch, Fix), those that were written. */
  readonly note: readonly { readonly label: string; readonly value: string }[];
  /** What to say when the note is empty. */
  readonly noNote: string;
}

export interface StepsBoardView {
  /** "Workout: Friday sparring" with the class it is for, or ''. */
  readonly heading: string;
  readonly steps: readonly StepLine[];
  /** The one sentence for a state with no steps to show, or ''. */
  readonly message: string;
  readonly link: { readonly href: string; readonly label: string } | null;
  readonly oldNote: string;
  /** One line above the steps, or '' (a running session's workout taken out of use). */
  readonly notice: string;
  /** What Try again reads: the plan's steps, the running session, or either. */
  readonly retrySteps: boolean;
  readonly retrySession: boolean;
  readonly canRetry: boolean;
}

const EMPTY: StepsBoardView = {
  heading: '', steps: [], message: '', link: null, oldNote: '', notice: '', retrySteps: false, retrySession: false, canRetry: false,
};

function withRetry(view: Omit<StepsBoardView, 'canRetry'>): StepsBoardView {
  return { ...view, canRetry: view.retrySteps || view.retrySession };
}

function ownNote(block: BoardPlanBlock): StepLine['note'] {
  const lines: { label: string; value: string }[] = [];
  const add = (label: string, text: string | null | undefined) => {
    if ((text ?? '').trim() !== '') lines.push({ label, value: text as string });
  };
  add('Say', block.what_to_say);
  const explain = explainLine(block.what_to_explain ?? '');
  if (explain.value.trim() !== '') lines.push(explain);
  add('Watch', block.what_to_watch);
  add('Fix', block.what_to_fix);
  return lines;
}

export interface StepsBoardOptions {
  /** The last read of the running session failed and what is shown is the last good answer. */
  readonly sessionMayBeOld?: boolean;
}

/** Which script to read, and what the board says about it; null target says nothing. */
export function buildStepsBoard(target: StepsTarget, read: StepsRead | null, options: StepsBoardOptions = {}): StepsBoardView | null {
  if (target.kind === 'none') return null;
  // Nothing about the running session is known: no steps are shown under a guess; Try again reads it.
  if (target.kind === 'unknown') return withRetry({ ...EMPTY, message: STEP_WORDS.sessionUnknown, retrySession: true });
  const forClass = target.kind === 'class';
  const where = target.classTitle ? ` for ${target.classTitle}` : '';
  const sessionOld = options.sessionMayBeOld === true;
  const sessionNote = sessionOld ? STEP_WORDS.sessionMayBeOld : '';
  if (target.scriptId === null) {
    return forClass
      ? withRetry({ ...EMPTY, message: STEP_WORDS.noWorkoutClass, link: { href: SESSION_PLANS_HREF, label: STEP_WORDS.startOne }, oldNote: sessionNote, retrySession: sessionOld })
      : withRetry({ ...EMPTY, message: STEP_WORDS.noWorkoutSession, oldNote: sessionNote, retrySession: sessionOld });
  }
  if (read === null || read.state === 'loading') return withRetry({ ...EMPTY, message: STEP_WORDS.loading, oldNote: sessionNote, retrySession: sessionOld });
  if (read.state === 'failed') return withRetry({ ...EMPTY, message: STEP_WORDS.failed, oldNote: sessionNote, retrySteps: true, retrySession: sessionOld });
  if (read.state === 'notfound') return withRetry({ ...EMPTY, message: STEP_WORDS.notFound, oldNote: sessionNote, retrySteps: true, retrySession: sessionOld });
  const { plan } = read;
  const heading = `Workout: ${plan.name}${where}`;
  const oldNote = [read.mayBeOld ? STEP_WORDS.mayBeOld : '', sessionNote].filter(Boolean).join(' ');
  const retry = { retrySteps: read.mayBeOld, retrySession: sessionOld };
  const retired = plan.authoring_state === 'retired';
  // A class that has not started will start without a retired workout. A session already running it
  // finishes normally, so its coach keeps the steps, with one line above them.
  if (retired && forClass) {
    return withRetry({ ...EMPTY, heading, message: STEP_WORDS.retiredClass, oldNote, ...retry });
  }
  const notice = retired ? STEP_WORDS.retiredStillRuns : '';
  if (plan.blocks.length === 0) return withRetry({ ...EMPTY, heading, message: STEP_WORDS.noSteps, notice, oldNote, ...retry });
  const unsetPlan = holdsUnsetMinutes(plan.blocks);
  const steps = plan.blocks.map((block): StepLine => ({
    id: block.block_id,
    name: block.block_label,
    minutes: stepMinutesWords(block, unsetPlan),
    contact: humanizeContactLevel(block.contact_level),
    drillWithdrawn: block.drill_withdrawn === true,
    note: ownNote(block),
    noNote: block.drill_id ? STEP_WORDS.noNoteDrill : STEP_WORDS.noNote,
  }));
  return withRetry({ ...EMPTY, heading, steps, notice, oldNote, ...retry });
}
