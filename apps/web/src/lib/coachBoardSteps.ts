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
  retiredSession: 'This workout was taken out of use.',
  noSteps: 'This workout has no steps yet.',
  mayBeOld: 'This may be out of date: the steps could not be read again.',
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
  /** A read can be tried again (failed, not found, or older than the last attempt). */
  readonly canRetry: boolean;
  /** A read is the reason the steps area is on screen: it names the loading state. */
  readonly loading: boolean;
}

const EMPTY: StepsBoardView = { heading: '', steps: [], message: '', link: null, oldNote: '', canRetry: false, loading: false };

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

/** Which script to read, and what the board says about it; null target or a read for another plan says nothing. */
export function buildStepsBoard(target: StepsTarget, read: StepsRead | null): StepsBoardView | null {
  if (target.kind === 'none') return null;
  if (target.kind === 'unknown') return { ...EMPTY, message: STEP_WORDS.sessionUnknown };
  const forClass = target.kind === 'class';
  const where = target.classTitle ? ` for ${target.classTitle}` : '';
  if (target.scriptId === null) {
    return forClass
      ? { ...EMPTY, message: STEP_WORDS.noWorkoutClass, link: { href: SESSION_PLANS_HREF, label: STEP_WORDS.startOne } }
      : { ...EMPTY, message: STEP_WORDS.noWorkoutSession };
  }
  if (read === null || read.state === 'loading') return { ...EMPTY, message: STEP_WORDS.loading, loading: true };
  if (read.state === 'failed') return { ...EMPTY, message: STEP_WORDS.failed, canRetry: true };
  if (read.state === 'notfound') return { ...EMPTY, message: STEP_WORDS.notFound, canRetry: true };
  const { plan } = read;
  const heading = `Workout: ${plan.name}${where}`;
  const oldNote = read.mayBeOld ? STEP_WORDS.mayBeOld : '';
  if (plan.authoring_state === 'retired') {
    return { ...EMPTY, heading, message: forClass ? STEP_WORDS.retiredClass : STEP_WORDS.retiredSession, oldNote, canRetry: read.mayBeOld };
  }
  if (plan.blocks.length === 0) return { ...EMPTY, heading, message: STEP_WORDS.noSteps, oldNote, canRetry: read.mayBeOld };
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
  return { ...EMPTY, heading, steps, oldNote, canRetry: read.mayBeOld };
}
