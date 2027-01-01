'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';

import RoleStandaloneView from '@/components/RoleStandaloneView';
import {
  BLOCK_STATUSES,
  STATUS_BADGE,
  domainLabel,
  type DevelopmentBlockStatusValue,
} from '@/components/developmentBlockDomains';
import { apiBase } from '@/lib/apiBase';
import { formatGymDay, formatGymTimeOfDay } from '@/src/lib/gymTime';
import {
  deriveRouteChangeProposals,
  type ProposalGap,
  type RouteChangeProposal,
} from '@/src/lib/routeChangeProposals';
import ClusterNav from '@/components/ClusterNav';
import { DEVELOPMENT_PLANS_PAGE } from '@/components/athleteRecordPages';
import {
  ObjectiveOutcomeHistory,
  SessionObjectiveOutcome,
  EMPTY_OUTCOME_DRAFT,
  type OutcomeDraft,
  type OutcomeEntry,
  type OutcomesState,
} from '@/components/SessionObjectiveOutcomes';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { beginOlderRead, endOlderRead, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';
import { useRoomLook } from '@/components/look/roomLook';

import s from './CalendarTable.module.css';

/*
 * A coach's multi-week plan for one athlete: writing one, reading it back,
 * and correcting it.
 *
 * WHAT THIS PAGE IS NOT, and the omissions are the point. There is no
 * workload score, no readiness-adjusted volume, no ACWR, no fatigue or
 * injury-risk number, no taper percentage, no periodization label inferred
 * from a date range, and no progress bar. A block is a coach's stated
 * intention over a window; every one of those would be this platform making a
 * training-science claim it has no evidence for, on a record about a child.
 *
 * Nothing advances on its own either. A block becomes 'active' or 'completed'
 * because a coach said so -- "the window has elapsed" and "the plan was
 * carried out" are different claims and only the second one is coaching.
 */

/**
 * What a block is preparing for, resolved by the route.
 *
 * A NAME AND A DATE. Both competition surfaces are skeletal by owner decision
 * -- no brackets, no weight classes, no qualification rules -- so there is
 * nothing here to build a taper, a peak or a weight plan from, and this page
 * builds none. `sanctioning_body` is null for a wrestling league event because
 * that table HAS NO SUCH COLUMN; the panel says nothing rather than inventing
 * a body, which is exactly what "where stored" means.
 */
interface BlockTarget {
  kind: 'competition' | 'wrestling_event';
  id: string;
  name: string;
  date: string;
  location: string;
  sanctioning_body: string | null;
  status: 'planned' | 'completed' | 'cancelled';
}

/** Mirrors AthleteDevelopmentBlockRow, which is what the route returns. */
interface DevelopmentBlock {
  block_id: string;
  athlete_id: string;
  title: string;
  training_emphasis: string;
  starts_on: string;
  ends_on: string;
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  target_competition_id: string | null;
  target_wrestling_event_id: string | null;
  target: BlockTarget | null;
  created_by_account_id: string;
  /** Resolved server-side by the route. See withAuthorNames there. */
  created_by_name?: string;
  created_at: string;
  updated_at: string;
}

/** An option on the athlete picker, from GET /api/pilot/coach/athletes. */
interface AuthorizedAthlete {
  athlete_id: string;
  full_name: string;
}

/**
 * A delivered session a coach says supported this block, with the run's OWN
 * recorded account of itself.
 *
 * WHAT THE RUN WROTE, VERBATIM. deviation_note, what_worked and what_did_not
 * are the coach's own words about that session, already stored on the run
 * (one exception: a run the app closed after three hours idle carries the
 * app's own sentence saying so in deviation_note, sessionScriptRuns.ts);
 * this panel shows them and computes nothing from them. There is no session
 * count, no "sessions delivered against plan", no coverage bar and no
 * adherence figure. Plan-versus-actual now has its own panel below, and it
 * did not change that rule: it counts RECORDS ("3 sessions recorded"), never
 * records against a plan, because there is no denominator anywhere that could
 * honestly produce one.
 */
interface LinkedSession {
  run_id: string;
  script_id: string;
  script_name: string;
  delivered_on: string;
  delivered_by_account_id: string;
  run_state: string | null;
  athletes_present: number | null;
  blocks_completed: number | null;
  deviation_note: string;
  what_worked: string;
  what_did_not: string;
  linked_by_account_id: string;
  /** Resolved server-side by the route (session-block-links); the screen prints this, never the id. */
  linked_by_name?: string;
  linked_at: string;
}

/**
 * One of the block's Full Spectrum objectives, and one link saying a session
 * addressed it. Kept as two flat lists rather than a nested structure,
 * matching what the route returns and for the same reason: an objective with
 * no links must stay visibly an objective with no RECORDED links. Nested,
 * it would be indistinguishable from one a join dropped -- and a domain
 * showing nothing is not evidence that the domain was neglected.
 */
/* BlockObjective is declared once, below, in main's richer form: it carries
   the authorship and timestamps this lane's copy lacked, and types `status`
   as BlockStatus rather than a bare string. Both lanes added an interface of
   this name and the merge kept both with no conflict marker -- only tsc
   caught it. The narrower `status: string` copy is gone; nothing assigned to
   it needed the looser type. */

interface ObjectiveLink {
  run_id: string;
  objective_id: string;
  linked_by_account_id: string;
}

/**
 * A coach's dated judgement about how a block went. The whole of it is words
 * and one chosen state; there is no figure on this type and none may be added.
 */
interface BlockReview {
  review_id: string;
  block_id: string;
  adherence_state: string;
  deviations: string;
  reason: string;
  what_worked: string;
  what_did_not: string;
  next_adjustment: string;
  reviewed_by_account_id: string;
  /** Resolved server-side by the route (block-review); the screen prints this, never the id. */
  reviewed_by_name?: string;
  created_at: string;
}

/**
 * One source's contribution to "what was actually recorded".
 *
 * `recorded` IS A COUNT OF ROWS AND NOTHING ELSE. It says how many records
 * exist, never how much of the plan happened -- those are different claims and
 * only the first one has evidence. A zero means nobody wrote anything down.
 *
 * `openInWindow` is rows DUE OR PLANNED INSIDE THIS WINDOW that carry no event
 * date -- an assessment nobody administered, an intervention that never
 * started. They are evidence of what was meant to happen, never of what did,
 * so they are shown apart from the count rather than folded into it (which
 * would claim work that has not happened) or dropped (which would hide
 * records that exist).
 */
interface EvidenceSource {
  key: string;
  label: string;
  recorded: number;
  openInWindow: number;
  recent: { when: string; detail: string }[];
}

/** A settled session offered by the picker. */
interface SelectableRun {
  run_id: string;
  script_id: string;
  script_name: string;
  delivered_on: string;
  run_state: string | null;
  // What tells two runs of one plan on one day apart (26C-F5). started_at is null on a legacy
  // row, which is then shown with no time rather than a made-up one.
  started_at?: string | null;
  class_title?: string | null;
  delivered_by_name?: string;
  delivered_by_me?: boolean;
}

function runOptionsUrl(onOrBefore: string, before?: string): string {
  const params = new URLSearchParams({ runs: 'options' });
  if (onOrBefore) params.set('on_or_before', onOrBefore);
  if (before) params.set('before', before);
  return `${apiBase()}/api/pilot/coach/session-block-links?${params.toString()}`;
}

/** One picker option's words: plan, gym day and start time, class, who ran it (26C-F5). */
function selectableRunLabel(run: SelectableRun): string {
  // Day and time both from the start instant, in gym time, when there is one: delivered_on on a
  // live start is the database's date, which can be the next day for an evening class (review of
  // RUNS-1). A legacy row with no start shows delivered_on and no time.
  const time = formatGymTimeOfDay(run.started_at ?? null);
  const day = (time ? formatGymDay(run.started_at ?? null) : null) ?? formatGymDay(run.delivered_on) ?? run.delivered_on;
  const parts = [`${run.script_name} — ${time ? `${day}, ${time}` : day}`];
  if (run.class_title) parts.push(run.class_title);
  if (run.delivered_by_me) parts.push('You');
  else if (run.delivered_by_name) parts.push(`Run by ${run.delivered_by_name}`);
  return parts.join(' · ');
}

/* The lifecycle vocabulary and its badges are shared with the athlete's and
   guardian's read-only view of the same block: a family and their coach must
   not see one row wearing different colours or a different word. See
   components/developmentBlockDomains.ts for why the ladder is the planning
   one rather than a safety one. */
const STATUSES = BLOCK_STATUSES;
type BlockStatus = DevelopmentBlockStatusValue;

/* An EVENT's status, which is a different vocabulary from a block's and gets
   its own map rather than sharing one. A cancelled event is the case this
   whole panel has to get right: the block stays pointed at it and the
   cancellation is stated, because a coach who cannot tell a cancelled target
   from one that was never chosen will plan around a show that is not
   happening. 'restricted' rather than the safeguarding red -- a called-off
   fixture is not a participation block. */
const EVENT_STATUS_BADGE: Record<BlockTarget['status'], { className: string; label: string }> = {
  planned: { className: 'badge--cleared', label: 'Planned' },
  completed: { className: 'badge--monitor', label: 'Completed' },
  cancelled: { className: 'badge--restricted', label: 'Cancelled' },
};

const TARGET_KIND_LABEL: Record<BlockTarget['kind'], string> = {
  competition: 'Competition',
  wrestling_event: 'Wrestling event',
};

/* The five states the build order named, which are pilot.intervention_executions'
   own vocabulary rather than a second one invented here. 'unknown' leads the
   list and is the default because a coach who has not decided has not decided
   -- and because a default of 'delivered_as_planned' would make the easiest
   click the most flattering one. */
const ADHERENCE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'unknown', label: 'Unknown (honest default)' },
  { value: 'delivered_as_planned', label: 'Delivered as planned' },
  { value: 'delivered_with_deviations', label: 'Delivered with deviations' },
  { value: 'under_delivered', label: 'Under-delivered' },
  { value: 'not_delivered', label: 'Not delivered' },
];

const ADHERENCE_LABEL: Record<string, string> = Object.fromEntries(
  ADHERENCE_OPTIONS.map((option) => [option.value, option.label]),
);

const EMPTY_REVIEW_FORM = {
  adherence_state: 'unknown',
  deviations: '',
  reason: '',
  what_worked: '',
  what_did_not: '',
  next_adjustment: '',
};

/** A block template from GET /api/pilot/coach/development-block-templates. */
interface BlockTemplate {
  id: string;
  name: string;
  title: string;
  emphasis: string;
  evidence: { tag: 'SR/MA' | 'PS' | 'AI-H'; text: string }[];
}

/** A server error says no more than silence does: the route can fail after it has saved. Dealt with where a reply that was
    lost is: there the page reads again before it says anything, or says that it is not known. */
function orLost(response: Response) {
  if (response.status >= 500) throw new Error('No answer to go by.');
}
/** Sent, and no answer to go by: it may be in. */
const NOT_KNOWN = 'It is not known whether that was saved. Reload the page and look at this block before you send it again.';

const EMPTY_FORM = {
  title: '',
  training_emphasis: '',
  starts_on: '',
  ends_on: '',
  status: 'draft' as BlockStatus,
};

/** One row of pilot.athlete_development_block_objectives, as the route returns it. */
interface BlockObjective {
  objective_id: string;
  block_id: string;
  domain: string;
  objective: string;
  status: BlockStatus;
  created_by_account_id: string;
  created_at: string;
  updated_at: string;
}

const EMPTY_OBJECTIVE_FORM = { domain: '', objective: '', status: 'draft' as BlockStatus };

// The line already ruled for a send that fails after the coach moved on
// (OD-2026-10-01-003 item 3, A; WRONGREC-1).
const PREVIOUS_ATHLETE_SEND_FAILED =
  'Something you submitted for the athlete you were on before did not go through. Go back to them and check.';
/** The same, sent with no answer to go by: it may be in. */
const PREVIOUS_ATHLETE_NOT_KNOWN =
  'It is not known whether something you submitted for the athlete you were on before was saved. Go back to them and check before you send it again.';

/** Whose account is signed in here. Asked only when a reply was lost and it matters whose record is in the list. */
async function signedInAccount(): Promise<string | null> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include', cache: 'no-store' });
    const said = (response.ok ? await response.json() : {}) as { account_id?: unknown };
    return typeof said.account_id === 'string' ? said.account_id : null;
  } catch {
    return null;
  }
}

/** Where on the page an answer belongs: a part of one block's sheet, or the new plan (no block). `title` names the block. */
type BlockPart = 'route' | 'target' | 'sessions' | 'review' | 'edit' | 'objectives';
interface AnswerPlace { readonly blockId: string; readonly part: BlockPart | ''; readonly title: string }
const NEW_PLAN: AnswerPlace = { blockId: '', part: '', title: '' };

/** A part of the new drawing that the old one has no box for: there it adds nothing to the page. */
function Part({ made, className, name, children }: {
  readonly made: boolean; readonly className: string; readonly name?: string; readonly children: ReactNode;
}) {
  return made ? <div className={className} data-name={name}>{children}</div> : <>{children}</>;
}

/** What the last press came to, in the new drawing: beside what was pressed, and brought into sight. A word that all went
    well does not move the page under somebody who is typing somewhere else; a refusal does. While the list is read again
    the sheet still says what it said before (`rereading`), and that is told here too, not only at the top of the list. */
function Answer({ done, wrong, about, rereading }: {
  readonly done: string; readonly wrong: string; readonly about?: string; readonly rereading?: boolean;
}) {
  const line = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const at = document.activeElement;
    const typing = at !== null && at.matches('input, textarea') && !line.current?.parentElement?.contains(at);
    if (wrong || !typing) line.current?.scrollIntoView?.({ block: 'nearest' });
  }, [done, wrong]);
  return (
    <div ref={line} className={s.answer}>
      {about ? <p className="t-body m-0 font-semibold">{about}</p> : null}
      {done ? <p role="status" className="t-data m-0 text-[color:var(--brass-300)]">{done}</p> : null}
      {done && rereading ? <p className="t-muted m-0">Loading plans...</p> : null}
      {wrong ? (
        <div role="alert" className={s.warn}>
          <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">{wrong}</p>
        </div>
      ) : null}
    </div>
  );
}

export default function CoachDevelopmentBlocksPage() {
  // The new drawing: the long table where the wall calendar is made. One page, two drawings: the reads, the actions and
  // the words are the same lines below, and only what they are drawn on is chosen here.
  const made = useRoomLook('trainingPlan') === 'new';
  const on = (old: string, drawn: string) => (made ? drawn : old);
  const paper = made ? { 'data-paper': true } : {};
  const room = useRef<HTMLDivElement | null>(null);
  // The app's bar stays at the top of the window, one row high or three, and the tin with the athlete's name stops under it.
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!made || !bar) return undefined;
    const measure = () => room.current?.style.setProperty('--bar', `${bar.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, [made]);
  // A browser brings a text box or a day box that Tab reached to the very edge of the window, whatever margin the sheet
  // gives it, and there it is under the tin or the phone's foot bar. The page moves the rest of the way. Only for the
  // keyboard: a wheel or a finger is never pulled off its place.
  useEffect(() => {
    if (!made) return undefined;
    const pinned = (one: Element | null, part?: string) => one !== null && window.getComputedStyle(one, part).position === 'sticky';
    const clear = (event: KeyboardEvent) => {
      const box = document.activeElement;
      if (event.key !== 'Tab' || !box || !room.current?.contains(box) || !box.matches('input, textarea, select')) return;
      const bar = document.querySelector<HTMLElement>('[data-session-bar]');
      const table = box.closest('[data-name]');
      const top = (pinned(bar) ? bar?.offsetHeight ?? 0 : 0)
        + (pinned(table, '::before') ? Number.parseFloat(window.getComputedStyle(table as Element, '::before').height) || 0 : 0) + 12;
      const foot = document.querySelector('.job-bar--phone')?.getBoundingClientRect();
      const bottom = (foot && foot.height > 0 ? foot.top : window.innerHeight) - 12;
      const at = box.getBoundingClientRect();
      if (at.top < top) window.scrollBy(0, at.top - top);
      else if (at.bottom > bottom) window.scrollBy(0, Math.min(at.bottom - bottom, at.top - top));
    };
    window.addEventListener('keyup', clear);
    return () => window.removeEventListener('keyup', clear);
  }, [made]);

  const [athletes, setAthletes] = useState<AuthorizedAthlete[]>([]);
  const [rosterState, setRosterState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [athleteId, setAthleteId] = useState('');

  const [blocks, setBlocks] = useState<DevelopmentBlock[]>([]);
  /* Four states, not two. 'idle' (no athlete chosen), 'loading', 'loaded'
     (possibly empty) and 'unavailable' (the read failed) stay distinct
     because an error rendered as an empty list reads as "this athlete has no
     plan", and a coach would write a second one over the top of the first. */
  const [blocksState, setBlocksState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  /* Which athlete the panel below is FOR, as opposed to which one was asked
     about. A slow read for the athlete a coach just navigated away from must
     never land under the one they navigated to: the block cards carry no
     athlete name, and their edit and target controls submit only a block id,
     so a coach authorised for both children would be editing A's plan while
     the picker says B and nothing on screen would disagree.

     Same guard and same reason as CoachWorkspace's reviewAthleteRef, which
     this file should have copied in the first place. Found by review on
     #771. */
  const blocksAthleteRef = useRef('');
  // The list as it was last read. A press holds the list of the moment it was made, and its answer may come after a newer one.
  const newestBlocksRef = useRef<DevelopmentBlock[]>([]);

  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  /* 21B-F3: a new-block save whose reply was lost and whose list could not be
     re-read. While it stands, the next press of Save checks the list first and
     does not send, so a second tap cannot write a second block. */
  const unconfirmedSaveRef = useRef<{
    athleteId: string;
    sent: typeof EMPTY_FORM;
    before: Set<string> | null;
  } | null>(null);
  const [message, putMessage] = useState('');
  const [errorMessage, putErrorMessage] = useState('');
  /* Which press each of the words above answers. The new drawing puts them beside it: an answer can come after the
     coach went on to another block, so the place is set with the words and not with the press; and one block can be
     refused while another is saved, so each has a place of its own. */
  const [messagePlace, setMessagePlace] = useState<AnswerPlace>(NEW_PLAN);
  const [errorPlace, setErrorPlace] = useState<AnswerPlace>(NEW_PLAN);
  const tellAt = (place: AnswerPlace) => ({
    setMessage: (text: string) => { if (text) setMessagePlace(place); putMessage(text); },
    setErrorMessage: (text: string) => { if (text) setErrorPlace(place); putErrorMessage(text); },
  });
  const tellAtBlock = (blockId: string, part: BlockPart) => tellAt({
    blockId, part, title: blocks.find((block) => block.block_id === blockId)?.title ?? '',
  });
  const { setMessage, setErrorMessage } = tellAt(NEW_PLAN);

  /* Optional block templates (owner decision 2026-10-04, map item 22). A
     template only fills the form below; the coach edits it and the ordinary
     save stores what is in the boxes. Hidden for minors and for athletes with
     no date of birth unless the coach ticks the opt-in, which is not saved and
     is dropped by selectAthlete whenever the athlete changes. */
  const [templates, setTemplates] = useState<BlockTemplate[]>([]);
  const [templatesState, setTemplatesState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  const [templateAthleteIsAdult, setTemplateAthleteIsAdult] = useState(false);
  const [minorOptInFor, setMinorOptInFor] = useState('');
  const [templateId, setTemplateId] = useState('');
  /* Whether template text has been put in the form since the last save or
     athlete change. Separate from templateId on purpose: choosing "No
     template" after a template clears the picker but leaves its text in the
     boxes, and that text must still be dropped on an athlete change. */
  const [formHasTemplateText, setFormHasTemplateText] = useState(false);
  const minorOptIn = athleteId !== '' && minorOptInFor === athleteId;

  /* Called by selectAthlete and by the opt-in box, never from an effect. The
     previous read is aborted first, so an answer for the athlete a coach just
     left cannot land under the one they moved to. */
  const templatesAbortRef = useRef<AbortController | null>(null);

  async function loadTemplates(forAthleteId: string, optIn: boolean) {
    templatesAbortRef.current?.abort();
    setTemplateId('');
    if (!forAthleteId) {
      setTemplates([]);
      setTemplatesState('idle');
      return;
    }
    const controller = new AbortController();
    templatesAbortRef.current = controller;
    setTemplatesState('loading');
    try {
      const params = new URLSearchParams({ athlete_id: forAthleteId });
      if (optIn) params.set('minor_opt_in', '1');
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-block-templates?${params}`, {
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('templates');
      const payload = (await response.json()) as { athlete_is_adult?: boolean; templates?: BlockTemplate[] };
      if (controller.signal.aborted) return;
      setTemplates(payload.templates ?? []);
      setTemplateAthleteIsAdult(payload.athlete_is_adult === true);
      setTemplatesState('loaded');
    } catch (error) {
      if ((error as { name?: string }).name === 'AbortError' || controller.signal.aborted) return;
      setTemplates([]);
      setTemplatesState('unavailable');
    }
  }

  function applyTemplate(id: string) {
    setTemplateId(id);
    const template = templates.find((item) => item.id === id);
    if (!template) return;
    setFormHasTemplateText(true);
    setForm((current) => ({ ...current, title: template.title, training_emphasis: template.emphasis }));
  }

  const chosenTemplate = templates.find((item) => item.id === templateId);

  /* The events a coach may aim a block at. Organization fixtures, so this is
     loaded once rather than per athlete. Three states for the usual reason:
     an empty picker must not be the rendering of a failed read. */
  const [targetOptions, setTargetOptions] = useState<BlockTarget[]>([]);
  const [targetOptionsState, setTargetOptionsState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [targetBusyId, setTargetBusyId] = useState<string | null>(null);

  /* The sessions each block was worked in, keyed by block id, with a state
     per block rather than one for the panel as a whole: these are separate
     reads and one failing must not make the others render as "no sessions".
     A block missing from the state map has not been read yet. */
  const [sessionsByBlock, setSessionsByBlock] = useState<Record<string, LinkedSession[]>>({});
  const [sessionsStateByBlock, setSessionsStateByBlock] =
    useState<Record<string, 'loading' | 'loaded' | 'unavailable'>>({});
  /* The sessions a coach may attach. Organization fixtures carrying no
     athlete id, so this is loaded once rather than per block or per athlete --
     the same reasoning the competition picker records. */
  const [runOptions, setRunOptions] = useState<SelectableRun[]>([]);
  const [runOptionsState, setRunOptionsState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  /* Paging and the date filter (26C-F6): the route answers fifty at a time, newest first. "Show
     older" appends the next page after the last run shown; the date filter reloads from the top. */
  const [runOptionsHasMore, setRunOptionsHasMore] = useState(false);
  const [runOptionsOnOrBefore, setRunOptionsOnOrBefore] = useState('');
  const [runOptionsOlder, setRunOptionsOlder] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [linkBusyBlockId, setLinkBusyBlockId] = useState<string | null>(null);
  /* The block's objectives and the links against them, per block and with
     their own state, for the same reason the sessions have one: one block's
     failed read must not make another's render as "nothing recorded". */
  const [objectivesByBlock, setObjectivesByBlock] = useState<Record<string, BlockObjective[]>>({});
  const [objectiveLinksByBlock, setObjectiveLinksByBlock] = useState<Record<string, ObjectiveLink[]>>({});
  const [objectivesStateByBlock, setObjectivesStateByBlock] =
    useState<Record<string, 'loading' | 'loaded' | 'unavailable'>>({});
  const [objectiveBusyKey, setObjectiveBusyKey] = useState<string | null>(null);
  /* The coach's recorded session outcomes per block (lane OUTCOME-1c), with
     their own state: a failed read says so rather than "no outcome recorded". */
  const [outcomesByBlock, setOutcomesByBlock] = useState<Record<string, OutcomeEntry[]>>({});
  const [outcomesStateByBlock, setOutcomesStateByBlock] = useState<Record<string, OutcomesState>>({});
  /* What a coach has chosen and typed but not yet recorded, keyed
     `${run_id}:${objective_id}`, and which one is being saved. Held here and
     not in each form, because marking an objective reads the objectives
     again and every form is re-rendered from scratch: a draft held inside a
     form would be lost, and a save in flight would lose its button. */
  const [outcomeDrafts, setOutcomeDrafts] = useState<Record<string, OutcomeDraft>>({});
  const [outcomeSavingKey, setOutcomeSavingKey] = useState<string | null>(null);

  /* Plan versus what was actually recorded, per block. Two halves kept in two
     places on purpose: `reviewsByBlock` is what a human said, `evidenceByBlock`
     is what is on record elsewhere, and nothing on this page joins them into a
     verdict. */
  const [reviewsByBlock, setReviewsByBlock] = useState<Record<string, BlockReview[]>>({});
  const [evidenceByBlock, setEvidenceByBlock] = useState<Record<string, EvidenceSource[]>>({});
  const [reviewStateByBlock, setReviewStateByBlock] =
    useState<Record<string, 'loading' | 'loaded' | 'unavailable'>>({});
  const [reviewForms, setReviewForms] = useState<Record<string, typeof EMPTY_REVIEW_FORM>>({});
  const [reviewBusyBlockId, setReviewBusyBlockId] = useState<string | null>(null);

  /* The open edit forms, by block. The old drawing has one at a time; in the new one a second does not take
     away what was typed in the first. A change of athlete shuts them all (selectAthlete).
     Each holds only what was typed in it. The rest is the block as it was last read: another coach can complete a block
     while an edit of it is open here, and a Save that sent the form as it was opened would make it active again. */
  const [editForms, setEditForms] = useState<Record<string, Partial<typeof EMPTY_FORM>>>({});
  const editOf = (block: DevelopmentBlock): typeof EMPTY_FORM => ({
    title: block.title,
    training_emphasis: block.training_emphasis,
    starts_on: block.starts_on,
    ends_on: block.ends_on,
    status: block.status,
    ...editForms[block.block_id],
  });
  const closeEdit = (blockId: string) => setEditForms((prior) => (
    Object.fromEntries(Object.entries(prior).filter(([id]) => id !== blockId))
  ));
  // Which block's edit is out. In the new drawing another can be open beside it, and only the one that was sent is held
  // and says so; the old drawing says it on the form that is open.
  const [editBusyId, setEditBusyId] = useState<string | null>(null);
  const editIsOut = (blockId: string) => (made ? editBusyId === blockId : editBusyId !== null);

  /* OBJECTIVES ARE LOADED PER BLOCK, ON DEMAND.
     A coach with a dozen blocks on screen has no use for a dozen extra reads,
     and each one is a separate authorization decision at the route. Only the
     opened block is fetched.

     Keyed by block id rather than held as one list, because two blocks can be
     open in sequence and an answer for the first must never render under the
     second -- the same failure blocksAthleteRef exists to prevent one level
     up. Here the block id IS the key, so a late answer lands in its own slot
     and is simply not the one being rendered. */
  const [openObjectivesId, setOpenObjectivesId] = useState<string | null>(null);
  /* One open block per panel, exactly as openObjectivesId does it. Not a set:
     these read a child's training record, and leaving several expanded across
     a roster is how the page drifts back to reading everything for everyone. */
  const [openSessionsId, setOpenSessionsId] = useState<string | null>(null);
  const [openReviewId, setOpenReviewId] = useState<string | null>(null);
  // objectivesByBlock is declared above, with the link state it is read
  // beside. Identical declaration, duplicated by the same silent merge.
  const [objectivesState, setObjectivesState] = useState<
    Record<string, 'loading' | 'loaded' | 'unavailable'>
  >({});
  // By block, so that in the new drawing what was typed is still there when a panel is opened again.
  const [objectiveForms, setObjectiveForms] = useState<Record<string, typeof EMPTY_OBJECTIVE_FORM>>({});
  // The block whose new objective is out, so that no other block says "Saving…".
  const [objectiveSavingId, setObjectiveSavingId] = useState<string | null>(null);
  const [objectiveMovingId, setObjectiveMovingId] = useState<string | null>(null);

  /* The domain vocabulary, from the server. Not a local constant: the ten
     values belong to the migration's CHECK, and a screen offering an eleventh
     would fail the write with a database error a coach cannot act on. Three
     states for the usual reason -- an empty picker must not be the rendering
     of a failed read. */
  const [domains, setDomains] = useState<string[]>([]);
  const [domainsState, setDomainsState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  /* Proposed route changes (CAP-C-006, ROUTE-1): computed, never stored. RC-3
     reads the athlete's gaps (the coach board's own read) and each ACTIVE
     block's objectives, in maps of their own: objectivesByBlock already has
     two writers. */
  const [proposalGaps, setProposalGaps] = useState<ProposalGap[]>([]);
  const [proposalObjectives, setProposalObjectives] = useState<Record<string, BlockObjective[]>>({});
  const [proposalsState, setProposalsState] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>('idle');
  // Dismiss hides a proposal for this visit only, as the coach board does.
  const [dismissedProposals, setDismissedProposals] = useState<ReadonlySet<string>>(new Set());
  const [proposalBusyKey, setProposalBusyKey] = useState<string | null>(null);
  const [proposalDrafts, setProposalDrafts] = useState<Record<string, { domain: string; objective: string }>>({});
  // Only the latest proposal read may land: an older one would bring back a proposal just applied.
  const proposalsSeqRef = useRef(0);

  // The athlete a link handed to this page (lane AS-11, CF-15; Passbook's
  // line): undefined until it is taken, once, on the first mount; then the id
  // until the roster answers, then null. The picker stays disabled until the
  // roster answers, so the coach cannot have chosen anyone before this runs.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);
  // Chosen only if this page's own roster, which the server answers, lists
  // them; anything else opens the page with nobody chosen, as it always did.
  const openArrivingAthlete = useEffectEvent((items: AuthorizedAthlete[]) => {
    const arriving = arrivalAthleteRef.current;
    arrivalAthleteRef.current = null;
    if (arriving && items.some((athlete) => athlete.athlete_id === arriving)) selectAthlete(arriving);
  });

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(DEVELOPMENT_PLANS_PAGE);
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster');
        const payload = (await response.json()) as { items?: AuthorizedAthlete[] };
        const items = payload.items ?? [];
        setAthletes(items);
        setRosterState('loaded');
        openArrivingAthlete(items);
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        // An empty picker would read as "you have no athletes", which this
        // read did not establish.
        setAthletes([]);
        setRosterState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/development-blocks?targets=options`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('targets');
        const payload = (await response.json()) as { options?: BlockTarget[] };
        setTargetOptions(payload.options ?? []);
        setTargetOptionsState('loaded');
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        // Not "your gym has no competitions on the calendar" -- this read did
        // not establish that, and a coach reading it would stop looking.
        setTargetOptions([]);
        setTargetOptionsState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/development-block-objectives?domains=options`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (!response.ok) throw new Error('domains');
        const payload = (await response.json()) as { domains?: string[] };
        setDomains(payload.domains ?? []);
        setDomainsState('loaded');
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        setDomains([]);
        setDomainsState('unavailable');
      }
    })();
    return () => controller.abort();
  }, []);

  /* The filter the list on screen was read under; a "show older" answer for another filter is
     dropped. Set by the effect that reads the first page, not during render. */
  const runOptionsFilterRef = useRef('');
  const olderRunsGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const focusAfterOlder = useFocusAfterOlder();

  useEffect(() => {
    const controller = new AbortController();
    runOptionsFilterRef.current = runOptionsOnOrBefore;
    void (async () => {
      try {
        const response = await fetch(runOptionsUrl(runOptionsOnOrBefore), {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('runs');
        const payload = (await response.json()) as { runs?: SelectableRun[]; has_more?: boolean };
        setRunOptions(payload.runs ?? []);
        setRunOptionsHasMore(payload.has_more === true);
        setRunOptionsState('loaded');
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError') return;
        // Not "no sessions have been delivered here" -- this read did not
        // establish that, and a coach reading it would stop looking.
        setRunOptions([]);
        setRunOptionsHasMore(false);
        setRunOptionsState('unavailable');
      }
    })();
    return () => controller.abort();
  }, [runOptionsOnOrBefore]);

  /* The next page, after the last run shown. A failed read says so and keeps the runs already
     listed; the filter it was read under is checked again so a page for an old filter is dropped. */
  const showOlderRuns = async (select: HTMLElement | null) => {
    const last = runOptions[runOptions.length - 1];
    if (!last) return;
    const filter = runOptionsOnOrBefore;
    // A read for this filter that is out refuses the press (a ref: two quick presses send one). A
    // changed filter starts its own read at once; the old one ends without touching the new list.
    const readOut = beginOlderRead(olderRunsGuard, filter);
    if (!readOut) return;
    setRunOptionsOlder('loading');
    try {
      const response = await fetch(runOptionsUrl(filter, last.run_id), { method: 'GET', credentials: 'include' });
      if (!response.ok) throw new Error('runs');
      const payload = (await response.json()) as { runs?: SelectableRun[]; has_more?: boolean };
      if (runOptionsFilterRef.current !== filter) return;
      const older = payload.runs ?? [];
      setRunOptions((shown) => {
        const seen = new Set(shown.map((run) => run.run_id));
        return [...shown, ...older.filter((run) => !seen.has(run.run_id))];
      });
      setRunOptionsHasMore(payload.has_more === true);
      setRunOptionsOlder('idle');
      // The last page takes the button away: focus goes to the picker, whose options cannot take it.
      if (payload.has_more !== true) focusAfterOlder(() => select);
    } catch {
      if (runOptionsFilterRef.current !== filter) return;
      setRunOptionsOlder('failed');
    } finally {
      endOlderRead(olderRunsGuard, readOut);
    }
  };

  /* Only the newest read of a kind, for a block, may paint (4C-F4, 4C-F5). A
     link or unlink starts a fresh read while an earlier one may still be in
     flight; an older answer landing last would put the old list back. */
  const readSeqRef = useRef<Record<string, number>>({});
  const startRead = (kind: string, blockId: string) => {
    const key = `${kind}:${blockId}`;
    const seq = (readSeqRef.current[key] ?? 0) + 1;
    readSeqRef.current[key] = seq;
    return () => readSeqRef.current[key] !== seq;
  };

  /* The sessions one block was worked in.
   *
   * Read per block rather than in one sweep because the route gates each
   * block on its own athlete: one call per block is what the authorization
   * boundary actually is, and batching would mean inventing a bulk endpoint
   * whose gate is a different shape. A failure marks THAT block unavailable
   * and leaves the others alone. */
  const loadSessionsForBlock = useCallback(async (blockId: string) => {
    const stale = startRead('sessions', blockId);
    setSessionsStateByBlock((prior) => ({ ...prior, [blockId]: 'loading' }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/session-block-links?block_id=${encodeURIComponent(blockId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('sessions');
      const payload = (await response.json()) as { sessions?: LinkedSession[] };
      // A read a newer one has replaced says nothing about the record now.
      if (stale()) return null;
      setSessionsByBlock((prior) => ({ ...prior, [blockId]: payload.sessions ?? [] }));
      setSessionsStateByBlock((prior) => ({ ...prior, [blockId]: 'loaded' }));
      return payload.sessions ?? [];
    } catch {
      // An empty list here would read as "no session has worked this plan",
      // which is a claim about the coach's own delivery that this failed read
      // did not establish.
      if (!stale()) {
        setSessionsByBlock((prior) => ({ ...prior, [blockId]: [] }));
        setSessionsStateByBlock((prior) => ({ ...prior, [blockId]: 'unavailable' }));
      }
      return null;
    }
  }, []);

  /* One read per block gives both halves: what the block is trying to move,
     and which sessions a coach says worked on each. The route gates on the
     block, so one call per block is what the authorization boundary is. */
  const loadObjectivesForBlock = useCallback(async (blockId: string) => {
    setObjectivesStateByBlock((prior) => ({ ...prior, [blockId]: 'loading' }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/session-objective-links?block_id=${encodeURIComponent(blockId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('objectives');
      const payload = (await response.json()) as {
        objectives?: BlockObjective[];
        links?: ObjectiveLink[];
      };
      setObjectivesByBlock((prior) => ({ ...prior, [blockId]: payload.objectives ?? [] }));
      setObjectiveLinksByBlock((prior) => ({ ...prior, [blockId]: payload.links ?? [] }));
      setObjectivesStateByBlock((prior) => ({ ...prior, [blockId]: 'loaded' }));
      return { objectives: payload.objectives ?? [], links: payload.links ?? [] };
    } catch {
      /* ONLY THE STATE MOVES. This used to clear objectivesByBlock and
         objectiveLinksByBlock too, on the reasoning that a failed read must
         not leave "this block has no objectives" standing -- which is the
         right instinct applied to the wrong map.

         objectivesByBlock IS SHARED WITH THE PRE-EXISTING loadObjectives,
         which tracks its own status in objectivesState. Clearing it here
         therefore reached into a read that had SUCCEEDED: the block's own
         objectives panel still saw objectivesState === 'loaded', now over an
         empty list, and rendered "Nothing recorded yet" for a block with
         three objectives. A 503 on this loader was being reported as a fact
         about the plan, on a surface this loader does not own.

         The state map is what stops a stale list reading as a fresh one --
         the section below requires 'loaded', and 'unavailable' says out loud
         that nobody could look. Nothing has to be deleted to achieve that,
         and deleting it is what caused the lie. */
      setObjectivesStateByBlock((prior) => ({ ...prior, [blockId]: 'unavailable' }));
      return null;
    }
  }, []);

  /* The outcomes a coach recorded for the block's addressed objectives. The
     route returns them only while each objective link stands, newest first
     within each session and objective. */
  const loadOutcomesForBlock = useCallback(async (blockId: string) => {
    const stale = startRead('outcomes', blockId);
    setOutcomesStateByBlock((prior) => ({ ...prior, [blockId]: 'loading' }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/session-objective-outcomes?block_id=${encodeURIComponent(blockId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('outcomes');
      const payload = (await response.json()) as { outcomes?: OutcomeEntry[] };
      if (stale()) return;
      setOutcomesByBlock((prior) => ({ ...prior, [blockId]: payload.outcomes ?? [] }));
      setOutcomesStateByBlock((prior) => ({ ...prior, [blockId]: 'loaded' }));
    } catch {
      if (stale()) return;
      setOutcomesStateByBlock((prior) => ({ ...prior, [blockId]: 'unavailable' }));
    }
  }, []);

  /* One read gives both halves of plan-versus-actual for a block.
     
     A FAILURE IS A FAILURE, NOT AN EMPTY RECORD. Every other loader on this
     page says so; here it is the difference between "nobody logged anything"
     and "nobody could look", and those two look identical the moment a failed
     read is allowed to render as zeroes. So the sources are cleared and the
     panel says it could not read them. */
  const loadReviewForBlock = useCallback(async (blockId: string) => {
    const stale = startRead('review', blockId);
    setReviewStateByBlock((prior) => ({ ...prior, [blockId]: 'loading' }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/block-review?block_id=${encodeURIComponent(blockId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('review');
      const payload = (await response.json()) as {
        reviews?: BlockReview[];
        evidence?: EvidenceSource[];
      };
      if (stale()) return null;
      setReviewsByBlock((prior) => ({ ...prior, [blockId]: payload.reviews ?? [] }));
      setEvidenceByBlock((prior) => ({ ...prior, [blockId]: payload.evidence ?? [] }));
      setReviewStateByBlock((prior) => ({ ...prior, [blockId]: 'loaded' }));
      return payload.reviews ?? [];
    } catch {
      if (!stale()) {
        setReviewsByBlock((prior) => ({ ...prior, [blockId]: [] }));
        setEvidenceByBlock((prior) => ({ ...prior, [blockId]: [] }));
        setReviewStateByBlock((prior) => ({ ...prior, [blockId]: 'unavailable' }));
      }
      return null;
    }
  }, []);

  /* A failed read is not "no gaps": RC-3 proposes nothing and says so. */
  const loadProposalInputs = useCallback(async (forAthleteId: string, loaded: DevelopmentBlock[]) => {
    const seq = ++proposalsSeqRef.current;
    const stale = () => seq !== proposalsSeqRef.current || blocksAthleteRef.current !== forAthleteId;
    const activeIds = loaded.filter((block) => block.status === 'active').map((block) => block.block_id);
    setProposalGaps([]);
    setProposalObjectives({});
    if (activeIds.length === 0) {
      setProposalsState('idle');
      return;
    }
    setProposalsState('loading');
    try {
      const [gapsResponse, ...objectiveResponses] = await Promise.all([
        fetch(
          `${apiBase()}/api/pilot/progression/gaps?athlete_id=${encodeURIComponent(forAthleteId)}`,
          { method: 'GET', credentials: 'include' },
        ),
        ...activeIds.map((blockId) => fetch(
          `${apiBase()}/api/pilot/coach/development-block-objectives?block_id=${encodeURIComponent(blockId)}`,
          { method: 'GET', credentials: 'include' },
        )),
      ]);
      if (!gapsResponse.ok || objectiveResponses.some((response) => !response.ok)) throw new Error('proposals');
      const gapsPayload = (await gapsResponse.json()) as { items?: ProposalGap[] };
      const objectivePayloads = (await Promise.all(
        objectiveResponses.map((response) => response.json()),
      )) as Array<{ objectives?: BlockObjective[] }>;
      if (stale()) return;
      setProposalGaps(gapsPayload.items ?? []);
      setProposalObjectives(Object.fromEntries(
        activeIds.map((blockId, index) => [blockId, objectivePayloads[index]?.objectives ?? []]),
      ));
      setProposalsState('loaded');
    } catch {
      if (stale()) return;
      setProposalsState('unavailable');
    }
  }, []);

  const loadBlocks = useCallback(async (forAthleteId: string) => {
    if (!forAthleteId) {
      setBlocks([]);
      setBlocksState('idle');
      setProposalsState('idle');
      return null;
    }
    // A read for an athlete no longer chosen is not started, so it can never
    // leave "Plans on record" on loading under the next one (WRONGREC-1).
    if (blocksAthleteRef.current !== forAthleteId) return null;
    setBlocksState('loading');
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/development-blocks?athlete_id=${encodeURIComponent(forAthleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('blocks');
      const payload = (await response.json()) as { blocks?: DevelopmentBlock[] };
      // The selection may have moved on while this was in flight. Dropping a
      // stale answer is right even though it means the panel keeps waiting:
      // the request for the CURRENT athlete is still coming.
      if (blocksAthleteRef.current !== forAthleteId) return null;
      const loaded = payload.blocks ?? [];
      newestBlocksRef.current = loaded;
      setBlocks(loaded);
      setBlocksState('loaded');
      // The one exception below (ROUTE-1, GO'd on #2484): one gaps read and one
      // objectives read per ACTIVE block, for the proposed route changes.
      void loadProposalInputs(forAthleteId, loaded);
      /* NO PER-BLOCK PANEL IS READ HERE ANY MORE. These three reads used to
         fire for every block on every roster load -- a dozen blocks meant
         thirty-six requests, each a separate authorization decision at its
         route, for panels a coach had not asked to see.

         The objectives panel on this same page already solved that by
         loading when a coach opens it, and its test says why in the page's
         own words: "A dozen blocks on screen must not mean a dozen extra
         reads". The other three panels now follow it, so the page has one
         interaction model instead of two.

         The cost is a click per panel per block, and it is worth naming
         rather than hiding: a coach who wants the sessions for one block
         asks for them. The alternative was reading everything for everyone
         on the chance they might look. */
      return loaded;
    } catch {
      // A failure for an athlete nobody is looking at any more must not blank
      // the panel belonging to the one they are.
      if (blocksAthleteRef.current !== forAthleteId) return null;
      newestBlocksRef.current = [];
      setBlocks([]);
      setBlocksState('unavailable');
      setProposalsState('idle');
      return null;
    }
  // No per-block panel loader in the deps any more: those are invoked from the
  // panel toggles. loadProposalInputs is stable (no deps).
  }, [loadProposalInputs]);

  /* 21B-F3: WHEN A SAVE'S REPLY IS LOST. The request may or may not have
     reached the server, so the screen never says "nothing was stored". It
     re-reads the list the save belongs to and says what the re-read shows:
     'done' (the change is there), 'missing' (it is not), or 'unread' (the
     re-read failed, so nothing is claimed either way). */
  function reportLostReply(
    { setMessage, setErrorMessage }: ReturnType<typeof tellAt>,
    verdict: 'done' | 'missing' | 'unread',
    done: string,
    missing: string,
  ) {
    if (verdict === 'done') {
      setMessage(`The reply was lost, but ${done}. The list shows it.`);
    } else if (verdict === 'missing') {
      setErrorMessage(`The reply was lost and ${missing}. You can try again.`);
    } else {
      setErrorMessage('The reply was lost and the list could not be re-read. Check the list before trying again.');
    }
  }

  /* Recording that a session supported this block, and taking it back.

     A statement, not a measurement. Linking says a coach believes that class
     moved this plan; nothing infers it from overlapping dates or from the
     athlete having been present, and unlinking removes the claim while
     leaving both the session and the block exactly as they were. */
  /* A link changes what the other panels count: outcomes are read only while a
     session's link stands, and plan-versus-actual counts linked sessions. Both
     are read again, so neither keeps the count from before the change. */
  async function refreshLinkDependents(blockId: string) {
    await Promise.all([loadOutcomesForBlock(blockId), loadReviewForBlock(blockId)]);
  }

  async function linkSession(blockId: string, runId: string) {
    const tell = tellAtBlock(blockId, 'sessions');
    const { setMessage, setErrorMessage } = tell;
    // One link at a time, and the select is disabled while it is in flight:
    // a second choice landing mid-write would attach a session the coach has
    // already moved on from.
    if (linkBusyBlockId || !runId) return;

    setLinkBusyBlockId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/session-block-links`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: runId, block_id: blockId }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; created?: boolean };
      orLost(response);
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That session could not be linked.');
        return;
      }
      // "Already linked" is not a failure and does not pretend to be a fresh
      // one either.
      setMessage(payload.created === false ? 'Already linked.' : 'Session linked.');
      await loadSessionsForBlock(blockId);
      await refreshLinkDependents(blockId);
    } catch {
      const list = await loadSessionsForBlock(blockId);
      reportLostReply(
        tell,
        list === null ? 'unread' : list.some((row) => row.run_id === runId) ? 'done' : 'missing',
        'the session was linked',
        'the session is not linked',
      );
      await refreshLinkDependents(blockId);
    } finally {
      setLinkBusyBlockId(null);
    }
  }

  async function unlinkSession(blockId: string, runId: string) {
    const tell = tellAtBlock(blockId, 'sessions');
    const { setMessage, setErrorMessage } = tell;
    if (linkBusyBlockId) return;

    setLinkBusyBlockId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/session-block-links`
        + `?run_id=${encodeURIComponent(runId)}&block_id=${encodeURIComponent(blockId)}`,
        { method: 'DELETE', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That link could not be removed.');
        return;
      }
      setMessage('Link removed.');
      await loadSessionsForBlock(blockId);
      await refreshLinkDependents(blockId);
    } catch {
      const list = await loadSessionsForBlock(blockId);
      reportLostReply(
        tell,
        list === null ? 'unread' : list.some((row) => row.run_id === runId) ? 'missing' : 'done',
        'the link was removed',
        'the link is still there',
      );
      await refreshLinkDependents(blockId);
    } finally {
      setLinkBusyBlockId(null);
    }
  }

  const loadObjectives = useCallback(async (blockId: string) => {
    setObjectivesState((prev) => ({ ...prev, [blockId]: 'loading' }));
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/development-block-objectives?block_id=${encodeURIComponent(blockId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('objectives');
      const payload = (await response.json()) as { objectives?: BlockObjective[] };
      setObjectivesByBlock((prev) => ({ ...prev, [blockId]: payload.objectives ?? [] }));
      setObjectivesState((prev) => ({ ...prev, [blockId]: 'loaded' }));
      return payload.objectives ?? [];
    } catch {
      /* Not an empty list. "This block has no objectives yet" and "the read
         failed" are different facts, and a coach shown the first when the
         second happened would write a second copy of a plan that is already
         there. */
      setObjectivesState((prev) => ({ ...prev, [blockId]: 'unavailable' }));
      return null;
    }
  }, []);

  /* Both mirror toggleObjectives: re-read on every open rather than trusting a
     cached list, because another coach may have linked a session or written a
     review since, and these panels are where a coach decides what is still
     missing. */
  function toggleSessions(blockId: string) {
    if (openSessionsId === blockId) {
      setOpenSessionsId(null);
      return;
    }
    setOpenSessionsId(blockId);
    setMessage('');
    setErrorMessage('');
    void loadSessionsForBlock(blockId);
    // The objective marks live inside each session card, so they are part of
    // the same question and are read with it rather than on their own toggle.
    void loadObjectivesForBlock(blockId);
    // So do the outcomes recorded under each addressed objective.
    void loadOutcomesForBlock(blockId);
  }

  function toggleReview(blockId: string) {
    if (openReviewId === blockId) {
      setOpenReviewId(null);
      return;
    }
    setOpenReviewId(blockId);
    setMessage('');
    setErrorMessage('');
    void loadReviewForBlock(blockId);
  }

  function toggleObjectives(blockId: string) {
    if (openObjectivesId === blockId) {
      setOpenObjectivesId(null);
      return;
    }
    setOpenObjectivesId(blockId);
    if (!made) setObjectiveForms({});
    setMessage('');
    setErrorMessage('');
    // Re-read on every open rather than trusting a cached list: another coach
    // may have added one, and this panel is where a coach decides what is
    // still missing.
    void loadObjectives(blockId);
    // Each objective shows the session outcomes recorded against it.
    void loadOutcomesForBlock(blockId);
  }

  function updateObjectiveForm(blockId: string, change: Partial<typeof EMPTY_OBJECTIVE_FORM>) {
    setObjectiveForms((prior) => ({ ...prior, [blockId]: { ...(prior[blockId] ?? EMPTY_OBJECTIVE_FORM), ...change } }));
  }

  async function submitObjective(event: React.FormEvent<HTMLFormElement>, blockId: string) {
    const tell = tellAtBlock(blockId, 'objectives');
    const { setMessage, setErrorMessage } = tell;
    event.preventDefault();
    if (objectiveSavingId) return;

    const objectiveForm = objectiveForms[blockId] ?? EMPTY_OBJECTIVE_FORM;
    const sentObjective = { ...objectiveForm };
    const objectivesBefore = objectivesState[blockId] === 'loaded'
      ? new Set((objectivesByBlock[blockId] ?? []).map((row) => row.objective_id))
      : null;
    setObjectiveSavingId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-block-objectives`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          block_id: blockId,
          domain: objectiveForm.domain,
          objective: objectiveForm.objective,
          status: objectiveForm.status,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        // The server's own words again. An objective refused for a blank
        // sentence must say so rather than "something went wrong".
        setErrorMessage(payload.error ?? 'That objective could not be saved.');
        return;
      }
      setObjectiveForms((prior) => ({ ...prior, [blockId]: EMPTY_OBJECTIVE_FORM }));
      setMessage('Objective saved.');
      // A new objective quiets RC-3 for older gaps; its inputs must see it.
      void loadProposalInputs(athleteId, made ? newestBlocksRef.current : blocks);
      await loadObjectives(blockId);
    } catch {
      const list = await loadObjectives(blockId);
      const found = list !== null && objectivesBefore !== null && list.some((row) => (
        !objectivesBefore.has(row.objective_id)
        && row.domain === sentObjective.domain
        && row.objective === sentObjective.objective.trim()
      ));
      reportLostReply(
        tell,
        list === null || objectivesBefore === null ? 'unread' : found ? 'done' : 'missing',
        'the objective was saved',
        'the objective is not in the list',
      );
      if (found) {
        setObjectiveForms((prior) => {
          const current = prior[blockId] ?? EMPTY_OBJECTIVE_FORM;
          return current.domain === sentObjective.domain && current.objective === sentObjective.objective
            && current.status === sentObjective.status ? { ...prior, [blockId]: EMPTY_OBJECTIVE_FORM } : prior;
        });
      }
    } finally {
      setObjectiveSavingId(null);
    }
  }

  async function moveObjective(blockId: string, objectiveId: string, status: BlockStatus) {
    const tell = tellAtBlock(blockId, 'objectives');
    const { setMessage, setErrorMessage } = tell;
    if (objectiveMovingId) return;

    setObjectiveMovingId(objectiveId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-block-objectives`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ objective_id: objectiveId, status }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That objective could not be moved.');
        return;
      }
      setMessage('Objective updated.');
      await loadObjectives(blockId);
    } catch {
      const list = await loadObjectives(blockId);
      reportLostReply(
        tell,
        list === null ? 'unread'
          : list.some((row) => row.objective_id === objectiveId && row.status === status) ? 'done' : 'missing',
        'the objective was moved',
        'the objective was not moved',
      );
    } finally {
      setObjectiveMovingId(null);
    }
  }

  /* Marking an objective a session addressed, and taking the mark back.

     A STATEMENT, NOT A MEASUREMENT, and the same refusal the session link
     makes one level up: nothing infers that a class worked an objective
     because its date fell in the window or because the domain sounds like the
     drills. A coach says so.

     The block id travels with every call because the route gates on it -- a
     group session serves several children's blocks, and a run-wide write
     would be a write about a child this coach may not have. */
  async function toggleObjective(
    blockId: string,
    runId: string,
    objectiveId: string,
    currentlyLinked: boolean,
  ) {
    const tell = tellAtBlock(blockId, 'sessions');
    const { setMessage, setErrorMessage } = tell;
    // One at a time. The controls are disabled while any is in flight, so a
    // second click cannot race the reload that follows the first.
    if (objectiveBusyKey || outcomeSavingKey) return;

    setObjectiveBusyKey(`${runId}:${objectiveId}`);
    setMessage('');
    setErrorMessage('');
    try {
      const response = currentlyLinked
        ? await fetch(
          `${apiBase()}/api/pilot/coach/session-objective-links`
          + `?run_id=${encodeURIComponent(runId)}`
          + `&objective_id=${encodeURIComponent(objectiveId)}`
          + `&block_id=${encodeURIComponent(blockId)}`,
          { method: 'DELETE', credentials: 'include' },
        )
        : await fetch(`${apiBase()}/api/pilot/coach/session-objective-links`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ run_id: runId, objective_id: objectiveId, block_id: blockId }),
        });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        // The server's own words. An objective refused because the session
        // does not support its block must say that.
        setErrorMessage(payload.error ?? 'That objective could not be changed.');
        return;
      }
      setMessage(currentlyLinked ? 'Objective unmarked.' : 'Objective marked.');
      // Read it back rather than toggling the local copy: what is on screen
      // should be what was stored.
      await loadObjectivesForBlock(blockId);
      // Outcomes are read only while their link stands, so a mark changes them too.
      await loadOutcomesForBlock(blockId);
    } catch {
      const read = await loadObjectivesForBlock(blockId);
      const linkedNow = read?.links.some((row) => row.run_id === runId && row.objective_id === objectiveId);
      reportLostReply(
        tell,
        read === null ? 'unread' : linkedNow === !currentlyLinked ? 'done' : 'missing',
        currentlyLinked ? 'the mark was removed' : 'the objective was marked',
        currentlyLinked ? 'the mark is still there' : 'the objective is not marked',
      );
      await loadOutcomesForBlock(blockId);
    } finally {
      setObjectiveBusyKey(null);
    }
  }

  /* Recording the coach's own reading of how the block went.

     THE JUDGEMENT IS THEIRS. Nothing on this page proposes a state, pre-fills
     one from the evidence counts, or changes the selection when the counts
     change. The form opens on 'unknown' and stays there until a human picks
     something else.

     REVIEWS ACCUMULATE. There is no edit path here by design: a judgement
     someone recorded at the time is a fact about that time, and a coach who
     changes their mind writes a new dated review beside the old one. */
  async function submitReview(blockId: string) {
    const tell = tellAtBlock(blockId, 'review');
    const { setMessage, setErrorMessage } = tell;
    if (reviewBusyBlockId) return;
    const form = reviewForms[blockId] ?? EMPTY_REVIEW_FORM;

    const reviewsBefore = reviewStateByBlock[blockId] === 'loaded'
      ? new Set((reviewsByBlock[blockId] ?? []).map((row) => row.review_id))
      : null;
    setReviewBusyBlockId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/block-review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ block_id: blockId, ...form }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        // The server's own words. A review refused for claiming deviations
        // without naming them must say that.
        setErrorMessage(payload.error ?? 'That review could not be recorded.');
        return;
      }
      setMessage('Review recorded.');
      setReviewForms((prior) => ({ ...prior, [blockId]: { ...EMPTY_REVIEW_FORM } }));
      // Read it back rather than pushing the local copy: what is on screen
      // should be what was stored.
      await loadReviewForBlock(blockId);
    } catch {
      const list = await loadReviewForBlock(blockId);
      const arrived = list === null || reviewsBefore === null ? [] : list.filter((row) => !reviewsBefore.has(row.review_id));
      // Another coach can have recorded one meanwhile: this one is in only if it is this coach's and says what was sent.
      const me = arrived.length > 0 ? await signedInAccount() : null;
      const found = me !== null && arrived.some((row) => row.reviewed_by_account_id === me
        && (Object.keys(form) as (keyof typeof form)[]).every((part) => row[part] === form[part].trim()));
      if (arrived.length > 0 && !found) {
        setErrorMessage("It is not known whether your review was recorded. Look at this plan's reviews before you send it again.");
      } else {
        reportLostReply(
          tell,
          list === null || reviewsBefore === null ? 'unread' : found ? 'done' : 'missing',
          'the review was recorded',
          'the review is not in the list',
        );
      }
      if (found) {
        // Only while the form still holds what was sent; words typed since stay.
        setReviewForms((prior) => (
          JSON.stringify(prior[blockId] ?? EMPTY_REVIEW_FORM) === JSON.stringify(form)
            ? { ...prior, [blockId]: { ...EMPTY_REVIEW_FORM } }
            : prior
        ));
      }
    } finally {
      setReviewBusyBlockId(null);
    }
  }

  function updateReviewForm(blockId: string, field: keyof typeof EMPTY_REVIEW_FORM, value: string) {
    setReviewForms((prior) => ({
      ...prior,
      [blockId]: { ...(prior[blockId] ?? EMPTY_REVIEW_FORM), [field]: value },
    }));
  }

  /* WRONGREC-1: while a save to one of this athlete's blocks is out (an
     edit, a target, a session link, an objective, a review, an outcome), the
     athlete cannot be changed, so its answer and re-read land under the
     athlete it was for. A new block and a route change handle a switch
     themselves (submitBlock, applyProposal), so they do not hold it. */
  const blockWriteOut = editBusyId !== null || targetBusyId !== null || linkBusyBlockId !== null || objectiveSavingId !== null
    || objectiveMovingId !== null || objectiveBusyKey !== null || reviewBusyBlockId !== null
    || outcomeSavingKey !== null;

  function selectAthlete(nextId: string) {
    // Set BEFORE the read starts, so an answer for the previous athlete that
    // arrives afterwards can recognise itself as stale.
    const previousAthleteId = blocksAthleteRef.current;
    blocksAthleteRef.current = nextId;
    setAthleteId(nextId);
    /* No setBlocks([]) here, deliberately. loadBlocks moves the panel to
       'loading' immediately and the list renders only in 'loaded', so the
       previous athlete's blocks are already off screen for the whole flight
       of the new read. A clear here would be a second mechanism for the same
       property -- and a mutation test proved it redundant: removing it broke
       nothing, because the state machine was doing the work. */
    // An edit holds the block as it was when it was opened. A proposal applied meanwhile, or another coach, may change
    // it before this coach comes back, and Save would put the old dates, words and status back over it.
    setEditForms({});
    setMessage('');
    setErrorMessage('');
    unconfirmedSaveRef.current = null;
    /* The template opt-in is for one athlete, once: switching away drops it,
       so coming back does not quietly restore it. Template text already in
       the form goes too -- it was offered for the previous athlete, and a
       minor's form must not arrive pre-filled with an adult template. */
    setMinorOptInFor('');
    // WRONGREC-1 (18G-F1 = 4C-F1): a block typed by hand for one athlete is
    // never saved as the next one's. A switch from one athlete to another
    // empties the form; what was typed before the first pick stays with it.
    if (formHasTemplateText || (previousAthleteId !== '' && previousAthleteId !== nextId)) {
      setForm(EMPTY_FORM);
      setFormHasTemplateText(false);
    }
    void loadTemplates(nextId, false);
    void loadBlocks(nextId);
  }

  async function submitBlock(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second click must not write a second plan. The guard is the busy flag
    // AND the disabled button, because a form can be submitted by keyboard
    // while a pointer is nowhere near the control.
    if (submitting || !athleteId) return;

    // WRONGREC-1: the answer is for this athlete and this form. If the coach
    // has moved on, a success is not shown under the next athlete and a
    // failure says so in the ruled words; the form is emptied only while it
    // still holds what was sent, so text typed since stays.
    const savedFor = athleteId;
    const sent = { ...form };
    const stillOn = () => blocksAthleteRef.current === savedFor;
    const unchangedForm = (current: typeof EMPTY_FORM, against: typeof EMPTY_FORM) =>
      current.title === against.title
      && current.training_emphasis === against.training_emphasis
      && current.starts_on === against.starts_on
      && current.ends_on === against.ends_on
      && current.status === against.status;
    /* What the re-read shows about a save whose reply was lost. A block counts
       as found only if it is new since the send (not in `before`) and carries
       the words and dates that were sent. */
    const checkLostSave = async (
      sentThen: typeof EMPTY_FORM,
      before: Set<string> | null,
    ) => {
      const list = await loadBlocks(savedFor);
      if (!stillOn()) {
        unconfirmedSaveRef.current = null;
        setErrorMessage(PREVIOUS_ATHLETE_NOT_KNOWN);
        return;
      }
      if (list === null) {
        unconfirmedSaveRef.current = { athleteId: savedFor, sent: sentThen, before };
        setErrorMessage('The reply was lost and the list could not be re-read. Check the list before saving again.');
        return;
      }
      // The list was read, so the hold is released either way.
      unconfirmedSaveRef.current = null;
      if (before === null) {
        // No list had been loaded before the send, so nothing says which block is new.
        setErrorMessage('The reply was lost. The list was re-read, but it cannot say whether this block is new. Check the list before saving again.');
        return;
      }
      const day = (value: string) => String(value).slice(0, 10);
      const found = list.some((row) => (
        !before.has(row.block_id)
        && row.title === sentThen.title.trim()
        && day(row.starts_on) === day(sentThen.starts_on)
        && day(row.ends_on) === day(sentThen.ends_on)
      ));
      if (found) {
        setForm((current) => (unchangedForm(current, sentThen) ? EMPTY_FORM : current));
        setTemplateId('');
        setFormHasTemplateText(false);
        setMessage('The reply was lost, but the block was saved. It is in the list below.');
      } else {
        setErrorMessage('The reply was lost and the block is not in the list. You can save it again.');
      }
    };
    setSubmitting(true);
    setMessage('');
    setErrorMessage('');
    const pending = unconfirmedSaveRef.current;
    if (pending && pending.athleteId === savedFor) {
      // An earlier save is unconfirmed: look, do not send.
      try {
        await checkLostSave(pending.sent, pending.before);
      } finally {
        setSubmitting(false);
      }
      return;
    }
    const before = blocksState === 'loaded' ? new Set(blocks.map((row) => row.block_id)) : null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-blocks`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: savedFor,
          title: sent.title,
          training_emphasis: sent.training_emphasis,
          starts_on: sent.starts_on,
          ends_on: sent.ends_on,
          status: sent.status,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        if (!stillOn()) {
          setErrorMessage(PREVIOUS_ATHLETE_SEND_FAILED);
          return;
        }
        // The server's own words. A block refused for ending before it begins
        // must say that, not "something went wrong".
        setErrorMessage(payload.error ?? 'That block could not be saved.');
        return;
      }
      if (!stillOn()) return;
      setForm((current) => (unchangedForm(current, sent) ? EMPTY_FORM : current));
      setTemplateId('');
      setFormHasTemplateText(false);
      setMessage('Block saved.');
      // Read it back from the server rather than pushing the local copy into
      // the list: what is on screen should be what was stored.
      await loadBlocks(savedFor);
    } catch {
      await checkLostSave(sent, before);
    } finally {
      setSubmitting(false);
    }
  }

  function beginEdit(block: DevelopmentBlock) {
    setEditForms((prior) => (made ? { ...prior, [block.block_id]: {} } : { [block.block_id]: {} }));
    setMessage('');
    setErrorMessage('');
  }

  function updateEditForm(blockId: string, change: Partial<typeof EMPTY_FORM>) {
    setEditForms((prior) => (prior[blockId] ? { ...prior, [blockId]: { ...prior[blockId], ...change } } : prior));
  }

  async function saveEdit(block: DevelopmentBlock) {
    const blockId = block.block_id;
    const tell = tellAtBlock(blockId, 'edit');
    const { setMessage, setErrorMessage } = tell;
    if (editBusyId || !editForms[blockId]) return;
    /* Only what was typed. What is left out the route keeps as it is stored, so a Save cannot put back a status, a date or
       words that another coach has changed since this page last read the block. A value that was typed and put back is
       sent too: after a save nobody answered, the block may hold the other one. */
    const typed = editForms[blockId];
    setEditBusyId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-blocks`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ block_id: blockId, ...typed }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That change could not be saved.');
        return;
      }
      closeEdit(blockId);
      setMessage('Block updated.');
      await loadBlocks(athleteId);
    } catch {
      setErrorMessage(NOT_KNOWN);
    } finally {
      setEditBusyId(null);
    }
  }

  /* Setting or clearing what a block is preparing for. Its own request rather
     than a field on the edit form: clearing a target and leaving it alone are
     different intentions, and the route distinguishes them by whether the
     `target` key is present at all. */
  async function setTarget(blockId: string, choice: string) {
    const tell = tellAtBlock(blockId, 'target');
    const { setMessage, setErrorMessage } = tell;
    if (targetBusyId) return;
    setTargetBusyId(blockId);
    setMessage('');
    setErrorMessage('');
    try {
      const option = targetOptions.find((item) => `${item.kind}:${item.id}` === choice);
      const response = await fetch(`${apiBase()}/api/pilot/coach/development-blocks`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          block_id: blockId,
          // null clears it. An option the server did not offer cannot be
          // composed here: the value is looked up in the list it came from.
          target: option ? { kind: option.kind, id: option.id } : null,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That target could not be saved.');
        return;
      }
      setMessage(option ? 'Target saved.' : 'Target cleared.');
      await loadBlocks(athleteId);
    } catch {
      setErrorMessage(NOT_KNOWN);
    } finally {
      setTargetBusyId(null);
    }
  }

  /* Apply sends the request the edit or objective form would, and nothing else
     (no athlete or organization id); the route authorizes as it always has. */
  async function applyProposal(proposal: RouteChangeProposal) {
    const tell = tellAtBlock(proposal.block_id, 'route');
    const { setMessage, setErrorMessage } = tell;
    if (proposalBusyKey) return;
    const change = proposal.change;
    const draft = proposalDrafts[proposal.key];
    const objectiveText = draft?.objective ?? (change.kind === 'add_objective' ? change.objective_text : '');
    const forAthleteId = athleteId;
    setProposalBusyKey(proposal.key);
    setMessage('');
    setErrorMessage('');
    try {
      const response = change.kind === 'set_ends_on'
        ? await fetch(`${apiBase()}/api/pilot/coach/development-blocks`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ block_id: proposal.block_id, ends_on: change.to }),
        })
        : await fetch(`${apiBase()}/api/pilot/coach/development-block-objectives`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          // Families do not see a draft objective (OD-2026-10-09-004).
          body: JSON.stringify({
            block_id: proposal.block_id,
            domain: draft?.domain,
            objective: objectiveText,
            status: 'draft',
          }),
        });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      orLost(response);
      // The coach moved to another athlete mid-save: a refusal is said in the ruled words, and nothing else under them.
      if (blocksAthleteRef.current !== forAthleteId) {
        if (!response.ok) tellAt(NEW_PLAN).setErrorMessage(PREVIOUS_ATHLETE_SEND_FAILED);
        return;
      }
      if (!response.ok) {
        setErrorMessage(payload.error ?? 'That change could not be saved. The block is unchanged.');
        return;
      }
      setMessage(change.kind === 'set_ends_on'
        ? `Block now ends ${formatGymDay(change.to) ?? change.to}.`
        : 'Draft objective added.');
      if (change.kind === 'add_objective' && openObjectivesId === proposal.block_id) {
        void loadObjectives(proposal.block_id);
      }
      // ROUTE-1b: an end date typed in an open edit form goes, or its next Save would put it back over the one just
      // applied. Unsaved typing in the other fields is kept, and an end date nobody typed is never sent. No form can be
      // opened or saved until this Apply's re-read finishes (buttons below).
      if (change.kind === 'set_ends_on') {
        setEditForms((prior) => (prior[proposal.block_id]
          ? { ...prior, [proposal.block_id]: Object.fromEntries(Object.entries(prior[proposal.block_id]).filter(([part]) => part !== 'ends_on')) }
          : prior));
      }
      // Re-read, so a rule that no longer holds stops proposing.
      await loadBlocks(forAthleteId);
    } catch {
      // The coach moved on: under the next athlete's name, and so without a name or this block's title.
      if (blocksAthleteRef.current !== forAthleteId) tellAt(NEW_PLAN).setErrorMessage(PREVIOUS_ATHLETE_NOT_KNOWN);
      else setErrorMessage(NOT_KNOWN);
    } finally {
      setProposalBusyKey(null);
    }
  }

  const visibleProposals = deriveRouteChangeProposals(blocks, proposalObjectives, proposalGaps)
    .filter((proposal) => !dismissedProposals.has(proposal.key));

  const athleteName = athletes.find((item) => item.athlete_id === athleteId)?.full_name;

  /* While this athlete's list is read again (after a save, say) the new drawing leaves the sheets on the table under
     "Loading plans...": taking them away took the box somebody was typing in with them. What would act on a sheet
     that may be out of date waits for the answer (rereading). Another athlete's sheets are never left there. */
  const listShown = blocksState === 'loaded' || (made && blocksState === 'loading' && blocks.length > 0
    && blocks.every((block) => block.athlete_id === athleteId));
  const rereading = blocksState !== 'loaded';
  const onASheet = (place: AnswerPlace) => made && listShown && blocks.some((block) => block.block_id === place.blockId);
  const answerAt = (blockId: string, part: BlockPart) => {
    const here = (place: AnswerPlace) => onASheet(place) && place.blockId === blockId && place.part === part;
    const done = here(messagePlace) ? message : '';
    const wrong = here(errorPlace) ? errorMessage : '';
    return done || wrong ? <Answer key={`answer-${part}`} done={done} wrong={wrong} rereading={rereading} /> : null;
  };

  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel="/coach/development-blocks"
      allowedRoles={['coach', 'admin']}
      room="floor"
      showShellHeader={false}
    >
      <div ref={room} className={on('space-y-[var(--s5)]', s.room)}>
        <header className={on('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Athlete Development</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Development Plans</h1>
          <ClusterNav cluster="planning" />
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            A development plan is what you intend for one athlete over a window you choose, in your own
            words. The platform stores it and reads it back. It does not score it, grade it, or move it
            along on its own.
          </p>
          <Link href="/coach/session-scripts" className="btn btn--ghost mt-[var(--s4)]">
            Session Plans
          </Link>
        </header>

        <section className={on('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', s.who)} {...paper}>
          <h2 className={on('t-eyebrow', s.title)}>Athlete</h2>

          <div className="field">
            <label htmlFor="blockAthlete" className="t-label">Which athlete</label>
            <select
              id="blockAthlete"
              value={athleteId}
              onChange={(event) => selectAthlete(event.target.value)}
              disabled={rosterState !== 'loaded' || athletes.length === 0 || blockWriteOut}
              className="select"
            >
              <option value="">{rosterState === 'loading' ? 'Loading your athletes...' : 'Choose an athlete'}</option>
              {athletes.map((item) => (
                <option key={item.athlete_id} value={item.athlete_id}>{item.full_name}</option>
              ))}
            </select>
          </div>

          {rosterState === 'unavailable' && (
            <div className={on('rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]', s.warn)} {...paper}>
              <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                Your athletes could not be loaded, so there is nobody to choose. This is not a statement
                that your gym has none — reload and try again.
              </p>
            </div>
          )}

          {rosterState === 'loaded' && athletes.length === 0 && (
            <p className="t-body text-[color:var(--bone-300)]">
              There are no active athletes in your gym yet, so there is nobody to plan for. An
              administrator adds athletes to the gym.
            </p>
          )}
        </section>

        <Part made={made && athleteId !== ''} className={s.table} name={athleteName}>
        {athleteId && (
          <section className={on('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', s.tray)} {...paper}>
            <h2 className={on('t-eyebrow', s.band)}>New plan{athleteName ? ` for ${athleteName}` : ''}</h2>

            <div className={on('space-y-[var(--s3)]', s.templates)}>
              {((templatesState === 'loaded' && !templateAthleteIsAdult) || minorOptIn) && (
                <label className={on('flex items-center gap-[var(--s2)] t-body text-[color:var(--bone-300)]', `t-body ${s.tick}`)}>
                  <input
                    type="checkbox"
                    checked={minorOptIn}
                    onChange={(event) => {
                      setMinorOptInFor(event.target.checked ? athleteId : '');
                      void loadTemplates(athleteId, event.target.checked);
                    }}
                  />
                  Show block templates for this athlete (under 18 or no date of birth on file). Template numbers are
                  adult starting points; set this athlete&apos;s limits yourself.
                </label>
              )}

              {templatesState === 'unavailable' && (
                <p className="t-body text-[color:var(--bone-300)]">
                  Block templates could not be loaded. You can still write the block yourself.
                </p>
              )}

              {/* 'loaded' is the stale-read guard: the effect moves to 'loading' before
                  the next read, so the previous athlete's templates are never pickable
                  while it is in flight (page.test.tsx proves this). */}
              {templatesState === 'loaded' && templates.length > 0 && (
                <div className="field">
                  <label htmlFor="blockTemplate" className="t-label">Start from a template (optional)</label>
                  <select
                    id="blockTemplate"
                    value={templateId}
                    onChange={(event) => applyTemplate(event.target.value)}
                    className="select"
                  >
                    <option value="">No template, write my own</option>
                    {templates.map((template) => (
                      <option key={template.id} value={template.id}>{template.name}</option>
                    ))}
                  </select>
                  <p className="t-body text-[color:var(--bone-300)]">
                    Fills the title and emphasis below. Edit them before saving; only what is in the boxes is saved.
                  </p>
                </div>
              )}

              {chosenTemplate && (
                <div className={on('rounded-[var(--r-md)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]', s.slip)}>
                  <p className="t-label m-0">Evidence notes: {chosenTemplate.name}</p>
                  <ul className="m-0 space-y-[var(--s2)] pl-[var(--s4)]">
                    {chosenTemplate.evidence.map((note) => (
                      <li key={note.text} className="t-body text-[color:var(--bone-300)]">
                        <span className="t-data text-[color:var(--brass-300)]">[{note.tag}]</span> {note.text}
                      </li>
                    ))}
                  </ul>
                  <p className="t-body m-0 text-[color:var(--bone-300)]">
                    [SR/MA] systematic review or meta-analysis. [PS] primary study. [AI-H] AI rule of thumb, not from a
                    cited study. Sets, reps, %1RM and weeks in the template are all [AI-H].
                  </p>
                </div>
              )}
            </div>

            <form onSubmit={submitBlock} className={on('space-y-[var(--s4)]', s.write)}>
              <div className="field">
                <label htmlFor="blockTitle" className="t-label">Title</label>
                <input
                  id="blockTitle"
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                  className="input"
                  placeholder="Winter technical block"
                />
              </div>

              <div className="field">
                <label htmlFor="blockEmphasis" className="t-label">Training emphasis</label>
                <textarea
                  id="blockEmphasis"
                  value={form.training_emphasis}
                  onChange={(event) => setForm({ ...form, training_emphasis: event.target.value })}
                  rows={3}
                  className="textarea"
                  placeholder="What this block is for, in your own words."
                />
              </div>

              <div className={on('grid gap-[var(--s4)] sm:grid-cols-2', s.days)}>
                <div className="field">
                  <label htmlFor="blockStart" className="t-label">Starts on</label>
                  <input
                    id="blockStart"
                    type="date"
                    value={form.starts_on}
                    onChange={(event) => setForm({ ...form, starts_on: event.target.value })}
                    className="input"
                  />
                </div>
                <div className="field">
                  <label htmlFor="blockEnd" className="t-label">Ends on</label>
                  <input
                    id="blockEnd"
                    type="date"
                    value={form.ends_on}
                    onChange={(event) => setForm({ ...form, ends_on: event.target.value })}
                    className="input"
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="blockStatus" className="t-label">Status</label>
                <select
                  id="blockStatus"
                  value={form.status}
                  onChange={(event) => setForm({ ...form, status: event.target.value as BlockStatus })}
                  className="select"
                >
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>{STATUS_BADGE[status].label}</option>
                  ))}
                </select>
              </div>

              <button type="submit" disabled={submitting} className="btn disabled:cursor-not-allowed disabled:opacity-60">
                {submitting ? 'Saving…' : 'Save plan'}
              </button>
            </form>

            {!made && message ? <p className="t-data text-[color:var(--brass-300)]">{message}</p> : null}
            {!made && errorMessage ? (
              <div className="rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">{errorMessage}</p>
              </div>
            ) : null}
            {/* An answer about a block whose sheet is not on the table comes here too, and names the block. */}
            {made && message && !onASheet(messagePlace) ? (
              <Answer key="done" done={message} wrong="" about={messagePlace.title} />
            ) : null}
            {made && errorMessage && !onASheet(errorPlace) ? (
              <Answer key="wrong" done="" wrong={errorMessage} about={errorPlace.title} />
            ) : null}
          </section>
        )}

        {athleteId && (
          <section className={on('mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]', s.record)}>
            <h2 className={on('t-eyebrow', s.tape)}>Plans on record</h2>

            {blocksState === 'loading' && <p className={on('t-muted', `t-muted ${s.note}`)} {...paper}>Loading plans...</p>}

            {blocksState === 'unavailable' && (
              <div className={on('rounded-[var(--r-md)] border-2 border-[var(--restricted)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]', s.warn)} {...paper}>
                <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                  This athlete&apos;s blocks could not be read. This is not a statement that they have none —
                  do not write a new one over a plan you cannot see.
                </p>
              </div>
            )}

            {blocksState === 'loaded' && blocks.length === 0 && (
              <p className={on('t-muted', `t-muted ${s.note}`)} {...paper}>No development plan has been written for this athlete yet.</p>
            )}

            {listShown && blocks.length > 0 && (
              <ul className={on('space-y-[var(--s4)]', s.sheets)}>
                {blocks.map((block) => (
                  <li key={block.block_id} className={on('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)] space-y-[var(--s3)]', s.sheet)} {...paper}>
                    <Part made={made} className={s.face}>
                    <div className={on('flex flex-wrap items-center justify-between gap-[var(--s3)]', s.name)}>
                      <p className={on('t-body font-semibold', s.called)}>{block.title}</p>
                      <span className={`badge ${STATUS_BADGE[block.status].className}`}>
                        {STATUS_BADGE[block.status].label}
                      </span>
                    </div>
                    <p className={on('t-muted', s.when)}>
                      {formatGymDay(block.starts_on) ?? block.starts_on}
                      {' to '}
                      {formatGymDay(block.ends_on) ?? block.ends_on}
                    </p>
                    <p className={on('t-body text-[color:var(--bone-300)]', s.words)}>{block.training_emphasis}</p>
                    </Part>

                    <Part made={made} className={s.work}>
                    {block.status === 'active' && (
                      <RouteChangePanel
                        blockId={block.block_id}
                        blockTitle={block.title}
                        proposals={visibleProposals.filter((proposal) => proposal.block_id === block.block_id)}
                        inputsUnavailable={proposalsState === 'unavailable'}
                        domains={domainsState === 'loaded' ? domains : []}
                        drafts={proposalDrafts}
                        busyKey={proposalBusyKey}
                        onDraft={(key, draft) => setProposalDrafts((prior) => ({ ...prior, [key]: draft }))}
                        onApply={(proposal) => void applyProposal(proposal)}
                        onDismiss={(key) => setDismissedProposals((prior) => new Set(prior).add(key))}
                        made={made}
                        held={rereading}
                      />
                    )}
                    {answerAt(block.block_id, 'route')}

                    {/* WHAT THIS BLOCK IS PREPARING FOR.

                        A name, a date, where it is, who sanctions it if
                        anyone recorded that, and whether it is still
                        happening. Nothing else, and nothing derived: no
                        countdown driving a taper, no "weeks out" figure, no
                        peak week. Both competition surfaces are skeletal by
                        owner decision and carry nothing such a number could
                        honestly be built from. */}
                    <div className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]', s.event)}>
                      <p className="t-label m-0">Preparing for</p>

                      {block.target ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                            <p className="t-body m-0 font-semibold">{block.target.name}</p>
                            <span className={`badge ${EVENT_STATUS_BADGE[block.target.status].className}`}>
                              {EVENT_STATUS_BADGE[block.target.status].label}
                            </span>
                          </div>
                          <p className="t-muted m-0">
                            {TARGET_KIND_LABEL[block.target.kind]}
                            {' · '}
                            {formatGymDay(block.target.date) ?? block.target.date}
                            {/* Location and sanctioning body are shown ONLY
                                where they are stored. A wrestling league event
                                has no sanctioning_body column at all, and both
                                tables default location to an empty string, so
                                a blank is an absence and renders as nothing
                                rather than as an empty field. */}
                            {block.target.location ? ` · ${block.target.location}` : ''}
                            {block.target.sanctioning_body ? ` · ${block.target.sanctioning_body}` : ''}
                          </p>
                          {block.target.status === 'cancelled' && (
                            <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                              This event was cancelled. The block is still pointed at it — change or clear the
                              target if the plan has moved.
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="t-muted m-0">No event named. This block is a date range of its own.</p>
                      )}

                      {targetOptionsState === 'unavailable' && (
                        <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                          The gym&apos;s competitions and events could not be loaded, so there is nothing to
                          choose from. This is not a statement that none are scheduled.
                        </p>
                      )}

                      {targetOptionsState === 'loaded' && targetOptions.length === 0 && (
                        <p className="t-muted m-0">
                          No competition or league event has been recorded for this gym yet, so there is
                          nothing to aim a block at.
                        </p>
                      )}

                      {targetOptionsState === 'loaded' && targetOptions.length > 0 && (
                        <div className="field">
                          <label htmlFor={`target-${block.block_id}`} className="t-label">
                            Change what this block is preparing for
                          </label>
                          <select
                            id={`target-${block.block_id}`}
                            value={block.target ? `${block.target.kind}:${block.target.id}` : ''}
                            onChange={(event) => void setTarget(block.block_id, event.target.value)}
                            disabled={targetBusyId !== null || rereading}
                            className="select"
                          >
                            <option value="">No event</option>
                            {targetOptions.map((option) => (
                              <option key={`${option.kind}:${option.id}`} value={`${option.kind}:${option.id}`}>
                                {option.name}
                                {' — '}
                                {formatGymDay(option.date) ?? option.date}
                                {/* A cancelled fixture stays selectable and
                                    says so: a coach retargeting away from one
                                    has to be able to see which it was. */}
                                {option.status === 'cancelled' ? ' (cancelled)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                    {answerAt(block.block_id, 'target')}

                    {/* WHICH SESSIONS WORKED THIS BLOCK.

                        The build order's "which athlete development block a
                        session supports" and "which actual activities
                        occurred", from the two records that already hold
                        them: the link a coach made, and the run's own account
                        of itself.

                        NOTHING IS COUNTED. No "4 of 12 sessions", no coverage
                        bar, no adherence figure and no "on track" judgement.
                        Plan-versus-actual is the next slice; the moment
                        sessions are counted against a plan, a percentage
                        about a coach's work with a child is one aggregate
                        away, and it would be built out of links nobody
                        validated.

                        NOTHING IS INFERRED EITHER. A session appears here
                        because a coach said it belonged, never because its
                        date fell inside the window or because the athlete was
                        present. */}
                    <button
                      type="button"
                      className="btn btn--ghost"
                      aria-expanded={openSessionsId === block.block_id}
                      onClick={() => toggleSessions(block.block_id)}
                    >
                      {openSessionsId === block.block_id ? 'Hide sessions' : 'Sessions'}
                    </button>

                    {openSessionsId === block.block_id && (
                    <div className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]', s.panel)}>
                      <p className="t-label m-0">Sessions that worked this plan</p>

                      {sessionsStateByBlock[block.block_id] === 'loading' && (
                        <p className="t-muted m-0">Loading linked sessions...</p>
                      )}

                      {sessionsStateByBlock[block.block_id] === 'unavailable' && (
                        <div className={on('rounded-[var(--r-sm)] border-2 border-[var(--restricted)] p-[var(--s2)]', s.warn)}>
                          <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                            The linked sessions could not be read. This is not a statement that none
                            are linked — nobody could look.
                          </p>
                        </div>
                      )}

                      {sessionsStateByBlock[block.block_id] === 'loaded'
                        && (sessionsByBlock[block.block_id] ?? []).length === 0 && (
                        <p className="t-muted m-0">
                          No session has been linked to this block yet.
                        </p>
                      )}

                      {sessionsStateByBlock[block.block_id] === 'loaded'
                        && (sessionsByBlock[block.block_id] ?? []).map((session) => (
                        <div
                          key={session.run_id}
                          className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.16)] p-[var(--s2)] space-y-[var(--s2)]', s.slip)}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                            <p className="t-body m-0 font-semibold">{session.script_name}</p>
                            <button
                              type="button"
                              className="btn btn--ghost"
                              disabled={linkBusyBlockId !== null}
                              onClick={() => void unlinkSession(block.block_id, session.run_id)}
                            >
                              Unlink
                            </button>
                          </div>
                          <p className="t-muted m-0">
                            {formatGymDay(session.delivered_on) ?? session.delivered_on}
                          </p>
                          {/* The run's own words, verbatim, and each only when
                              the coach actually wrote one. An empty heading
                              over nothing would suggest the session had no
                              account of itself rather than that this field was
                              left blank. */}
                          {session.what_worked ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              What worked: {session.what_worked}
                            </p>
                          ) : null}
                          {session.what_did_not ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              What did not: {session.what_did_not}
                            </p>
                          ) : null}
                          {session.deviation_note ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              Deviation: {session.deviation_note}
                            </p>
                          ) : null}
                          <p className="t-muted m-0">Linked by {session.linked_by_name ?? 'Your coach'}</p>

                          {/* WHICH OBJECTIVES THIS SESSION ADDRESSED.

                              The build order's second bullet, and the last
                              piece of PR F. Every objective the block carries
                              is listed, marked or not, because the unmarked
                              ones are the point: a coach has to see what this
                              class did NOT touch in order to mark it, and
                              hiding them would make the list a summary of
                              itself.

                              NOTHING IS COUNTED. No "2 of 5", no per-domain
                              tally, no coverage bar. An objective with no mark
                              means nobody recorded one -- not that the domain
                              was neglected -- and rendering the second from
                              the first is exactly the honesty failure this
                              lane keeps refusing. */}
                          {objectivesStateByBlock[block.block_id] === 'unavailable' && (
                            <p className="t-muted m-0 text-[var(--restricted-ink)]">
                              This block&apos;s objectives could not be read, so there is nothing to
                              mark. This is not a statement that it has none.
                            </p>
                          )}

                          {objectivesStateByBlock[block.block_id] === 'loaded'
                            && (objectivesByBlock[block.block_id] ?? []).length > 0 && (
                            <div className="space-y-[var(--s2)]">
                              <p className="t-label m-0">Objectives this session addressed</p>
                              {(objectivesByBlock[block.block_id] ?? []).map((item) => {
                                const linked = (objectiveLinksByBlock[block.block_id] ?? []).some(
                                  (link) => link.run_id === session.run_id
                                    && link.objective_id === item.objective_id,
                                );
                                return (
                                  <div key={item.objective_id} className="space-y-[var(--s2)]">
                                    <button
                                      type="button"
                                      className={`btn ${linked ? '' : 'btn--ghost'}`}
                                      disabled={objectiveBusyKey !== null || outcomeSavingKey !== null}
                                      aria-pressed={linked}
                                      onClick={() => void toggleObjective(
                                        block.block_id, session.run_id, item.objective_id, linked,
                                      )}
                                    >
                                      {linked ? 'Addressed' : 'Not marked'}
                                      {': '}
                                      {item.objective}
                                    </button>
                                    {/* An outcome only under an objective this
                                        session is marked as addressing: the
                                        link keeps its meaning, and the outcome
                                        sits beside it (OUTCOME-1c). */}
                                    {linked && (
                                      <SessionObjectiveOutcome
                                        blockId={block.block_id}
                                        runId={session.run_id}
                                        objectiveId={item.objective_id}
                                        entries={(outcomesByBlock[block.block_id] ?? []).filter(
                                          (entry) => entry.run_id === session.run_id
                                            && entry.objective_id === item.objective_id,
                                        )}
                                        state={outcomesStateByBlock[block.block_id]}
                                        context={`${item.objective}, ${session.script_name}, ${
                                          formatGymDay(session.delivered_on) ?? session.delivered_on}`}
                                        draft={outcomeDrafts[`${session.run_id}:${item.objective_id}`]
                                          ?? EMPTY_OUTCOME_DRAFT}
                                        onDraft={(draft) => setOutcomeDrafts((prior) => ({
                                          ...prior, [`${session.run_id}:${item.objective_id}`]: draft,
                                        }))}
                                        saving={outcomeSavingKey === `${session.run_id}:${item.objective_id}`}
                                        onSaving={(saving) => setOutcomeSavingKey(
                                          saving ? `${session.run_id}:${item.objective_id}` : null,
                                        )}
                                        locked={objectiveBusyKey !== null || (outcomeSavingKey !== null
                                          && outcomeSavingKey !== `${session.run_id}:${item.objective_id}`)}
                                        onRecorded={() => loadOutcomesForBlock(block.block_id)}
                                      />
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}

                      {runOptionsState === 'unavailable' && (
                        <div className={on('rounded-[var(--r-sm)] border-2 border-[var(--restricted)] p-[var(--s2)]', s.warn)}>
                          <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                            The list of delivered sessions could not be read, so there is nothing to
                            choose from. This is not a statement that none have been delivered.
                          </p>
                        </div>
                      )}

                      {runOptionsState === 'loading' && (
                        <p className="t-muted m-0" role="status">Loading delivered sessions…</p>
                      )}

                      {runOptionsState === 'loaded' && runOptions.length === 0 && (
                        <p className="t-muted m-0">
                          {runOptionsOnOrBefore
                            ? 'No finished session was delivered on or before that day, so there is nothing to link.'
                            : 'No session has been delivered and finished in this gym yet, so there is nothing to link.'}
                        </p>
                      )}

                      {runOptionsState === 'loaded' && runOptions.length > 0 && (
                        <div className="field">
                          <label htmlFor={`link-session-${block.block_id}`} className="t-label">
                            Link a session
                          </label>
                          <select
                            id={`link-session-${block.block_id}`}
                            value=""
                            disabled={linkBusyBlockId !== null}
                            onChange={(event) => {
                              /* The submitted id is LOOKED UP, never parsed
                                 out of the raw select value: a run id
                                 containing the separator would otherwise be
                                 truncated on its way to the server. */
                              const chosen = runOptions.find((run) => run.run_id === event.target.value);
                              if (chosen) void linkSession(block.block_id, chosen.run_id);
                            }}
                            className="select"
                          >
                            <option value="">Choose a delivered session</option>
                            {runOptions.map((run) => (
                              <option key={run.run_id} value={run.run_id}>
                                {selectableRunLabel(run)}
                              </option>
                            ))}
                          </select>
                          {runOptionsHasMore && (
                            <button
                              type="button"
                              className="btn btn--ghost mt-[var(--s2)]"
                              aria-disabled={runOptionsOlder === 'loading'}
                              onClick={(event) => void showOlderRuns(event.currentTarget.parentElement?.querySelector('select') ?? null)}
                            >
                              {runOptionsOlder === 'loading' ? 'Loading older sessions…' : 'Show older sessions'}
                            </button>
                          )}
                          {runOptionsOlder === 'failed' && (
                            <p role="alert" className="m-0 mt-[var(--s2)] text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                              Older sessions could not be read just now. The sessions above are still offered.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Always on screen, even while a page loads or after a failed read, so the
                          coach can change or clear the day without the field jumping away. */}
                      <div className="field">
                        <label htmlFor={`link-session-before-${block.block_id}`} className="t-label">
                          Delivered on or before
                        </label>
                        <p id={`link-session-before-note-${block.block_id}`} className="t-muted m-0">
                          One day for the whole page: it filters the sessions offered on every block.
                          The day is the date the session was recorded under.
                        </p>
                        <input
                          id={`link-session-before-${block.block_id}`}
                          aria-describedby={`link-session-before-note-${block.block_id}`}
                          type="date"
                          className="input"
                          value={runOptionsOnOrBefore}
                          onChange={(event) => {
                            // The list shown was read under the old day: it is put away while the
                            // new first page is read, never offered under the new day.
                            setRunOptionsState('loading');
                            setRunOptionsOlder('idle');
                            setRunOptionsOnOrBefore(event.target.value);
                          }}
                        />
                      </div>
                    </div>
                    )}
                    {answerAt(block.block_id, 'sessions')}

                    {/* PLAN VERSUS WHAT WAS ACTUALLY RECORDED.

                        TWO HALVES, AND THIS PANEL NEVER JOINS THEM. Above is
                        what is on record elsewhere for this athlete in this
                        block's window; below is what a coach SAID about how
                        the block went. Nothing here compares the two, scores
                        the block, or decides whether the evidence supports the
                        state a coach chose. The build order settles it in its
                        own words -- "Do not invent an adherence percentage" --
                        and this is the surface where one would be assembled if
                        one ever were.

                        A COUNT IS A FACT ABOUT THE RECORD. "3 training
                        attempts recorded" is a statement about the database.
                        "3 of 12 delivered" would be a statement about a coach,
                        and there is no denominator anywhere that could
                        honestly produce one.

                        A ZERO IS NOT A FINDING. Nothing recorded means nobody
                        recorded anything -- not that the athlete did not train
                        and not that the coach neglected the block. Every count
                        says "recorded" for that reason.

                        NOTHING IS SUGGESTED. No state is pre-selected from the
                        counts, no adjustment is drafted, and SHADOW is not
                        consulted. The judgement is the coach's, and it is
                        theirs alone to write. */}
                    <button
                      type="button"
                      className="btn btn--ghost"
                      aria-expanded={openReviewId === block.block_id}
                      onClick={() => toggleReview(block.block_id)}
                    >
                      {openReviewId === block.block_id ? 'Hide plan vs actual' : 'Plan vs actual'}
                    </button>

                    {openReviewId === block.block_id && (
                    <div className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]', s.panel)}>
                      <p className="t-label m-0">Plan versus what was recorded</p>
                      <p className="t-muted m-0">
                        What is on record for this athlete between{' '}
                        {formatGymDay(block.starts_on) ?? block.starts_on}
                        {' and '}
                        {formatGymDay(block.ends_on) ?? block.ends_on}. These are counts of
                        records, not of what happened, and nothing here scores the block.
                      </p>

                      {reviewStateByBlock[block.block_id] === 'loading' && (
                        <p className="t-muted m-0">Loading the record...</p>
                      )}

                      {reviewStateByBlock[block.block_id] === 'unavailable' && (
                        <div className={on('rounded-[var(--r-sm)] border-2 border-[var(--restricted)] p-[var(--s2)]', s.warn)}>
                          <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                            The record for this block could not be read. This is not a statement
                            that nothing was recorded — nobody could look.
                          </p>
                        </div>
                      )}

                      {reviewStateByBlock[block.block_id] === 'loaded' && (
                        <div className="space-y-[var(--s2)]">
                          {(evidenceByBlock[block.block_id] ?? []).map((item) => (
                            <div
                              key={item.key}
                              className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.16)] p-[var(--s2)]', s.slip)}
                            >
                              <p className="t-body m-0">
                                {item.label}: {item.recorded} recorded
                              </p>
                              {/* What this window was MEANT to contain and
                                  does not, kept apart from the count. Folding
                                  it in would claim work that has not
                                  happened; dropping it would hide records
                                  that exist.

                                  The sentence used to read "more on record
                                  with no date, which this window cannot
                                  place". Both halves were wrong: these rows
                                  carry a due or planned date, and the window
                                  places them by it. What they have no date
                                  for is the EVENT -- because it has not
                                  happened. */}
                              {item.openInWindow > 0 ? (
                                <p className="t-muted m-0">
                                  {item.openInWindow} due or planned in this window with nothing
                                  recorded against them yet.
                                </p>
                              ) : null}
                              {/* The entries themselves, so a coach reads
                                  records rather than a number. */}
                              {item.recent.map((entry, index) => (
                                <p key={`${item.key}-${index}`} className="t-muted m-0">
                                  {formatGymDay(entry.when) ?? entry.when} — {entry.detail}
                                </p>
                              ))}
                            </div>
                          ))}
                          <p className="t-muted m-0">
                            A zero means nobody wrote anything down. It is not a statement that the
                            athlete did not train, or that this block went unworked.
                          </p>
                        </div>
                      )}

                      {reviewStateByBlock[block.block_id] === 'loaded'
                        && (reviewsByBlock[block.block_id] ?? []).length === 0 && (
                        <p className="t-muted m-0">
                          Nobody has reviewed this block yet.
                        </p>
                      )}

                      {/* Every review, newest first, not just the latest. An
                          earlier reading saying the block was off track and a
                          later one saying it recovered are both true, and
                          showing only the second erases the more useful half. */}
                      {reviewStateByBlock[block.block_id] === 'loaded'
                        && (reviewsByBlock[block.block_id] ?? []).map((item) => (
                        <div
                          key={item.review_id}
                          className={on('rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.16)] p-[var(--s2)] space-y-[var(--s2)]', s.slip)}
                        >
                          <p className="t-body m-0 font-semibold">
                            {ADHERENCE_LABEL[item.adherence_state] ?? item.adherence_state}
                          </p>
                          {item.deviations ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              Deviations: {item.deviations}
                            </p>
                          ) : null}
                          {item.reason ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              Reason: {item.reason}
                            </p>
                          ) : null}
                          {item.what_worked ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              What worked: {item.what_worked}
                            </p>
                          ) : null}
                          {item.what_did_not ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              What did not: {item.what_did_not}
                            </p>
                          ) : null}
                          {item.next_adjustment ? (
                            <p className="t-body m-0 text-[color:var(--bone-300)]">
                              Next adjustment: {item.next_adjustment}
                            </p>
                          ) : null}
                          <p className="t-muted m-0">
                            Reviewed by {item.reviewed_by_name ?? 'Your coach'}
                            {' — '}
                            {formatGymDay(item.created_at) ?? item.created_at}
                          </p>
                        </div>
                      ))}

                      <div className={on('space-y-[var(--s2)]', s.fill)}>
                        <p className="t-label m-0">Record a review</p>
                        <div className="field">
                          <label htmlFor={`adherence-${block.block_id}`} className="t-label">
                            How did it go
                          </label>
                          <select
                            id={`adherence-${block.block_id}`}
                            className="select"
                            value={(reviewForms[block.block_id] ?? EMPTY_REVIEW_FORM).adherence_state}
                            disabled={reviewBusyBlockId !== null}
                            onChange={(event) => updateReviewForm(
                              block.block_id, 'adherence_state', event.target.value,
                            )}
                          >
                            {ADHERENCE_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </div>

                        {([
                          ['deviations', 'What departed from the plan'],
                          ['reason', 'Why'],
                          ['what_worked', 'What worked'],
                          ['what_did_not', 'What did not'],
                          ['next_adjustment', 'What you will adjust'],
                        ] as const).map(([field, label]) => (
                          <div className="field" key={field}>
                            <label htmlFor={`${field}-${block.block_id}`} className="t-label">
                              {label}
                            </label>
                            <textarea
                              id={`${field}-${block.block_id}`}
                              className="textarea"
                              rows={2}
                              value={(reviewForms[block.block_id] ?? EMPTY_REVIEW_FORM)[field]}
                              disabled={reviewBusyBlockId !== null}
                              onChange={(event) => updateReviewForm(
                                block.block_id, field, event.target.value,
                              )}
                            />
                          </div>
                        ))}

                        <button
                          type="button"
                          className="btn"
                          disabled={reviewBusyBlockId !== null}
                          onClick={() => void submitReview(block.block_id)}
                        >
                          Record review
                        </button>
                        <p className="t-muted m-0">
                          Reviews are not edited. A later reading is recorded beside this one, and
                          both stay.
                        </p>
                      </div>
                    </div>
                    )}
                    {answerAt(block.block_id, 'review')}

                    {/* Attribution, plainly. Who wrote this plan is a fact
                        about the past and no edit path can rewrite it.

                        A NAME, not an account id. This line used to render
                        `Written by acct-coach-a`, which is not attribution --
                        it is the absence of it, shown to a coach who then
                        cannot tell which colleague planned the block. The
                        fallback is the route's own phrase, never the id:
                        OD-2026-10-06-025, "Show coach name, hide ID". */}
                    <p className={on('t-muted', s.by)}>
                      Written by {block.created_by_name ?? 'Your coach'}
                    </p>

                    {editForms[block.block_id] ? (
                      <div className={on('space-y-[var(--s3)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s3)]', s.panel)}>
                        <div className="field">
                          <label htmlFor={`edit-title-${block.block_id}`} className="t-label">Title</label>
                          <input
                            id={`edit-title-${block.block_id}`}
                            readOnly={made && editIsOut(block.block_id)}
                            value={editOf(block).title}
                            onChange={(event) => updateEditForm(block.block_id, { title: event.target.value })}
                            className="input"
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-emphasis-${block.block_id}`} className="t-label">Training emphasis</label>
                          <textarea
                            id={`edit-emphasis-${block.block_id}`}
                            readOnly={made && editIsOut(block.block_id)}
                            value={editOf(block).training_emphasis}
                            onChange={(event) => updateEditForm(block.block_id, { training_emphasis: event.target.value })}
                            rows={3}
                            className="textarea"
                          />
                        </div>
                        <div className={on('grid gap-[var(--s3)] sm:grid-cols-2', s.days)}>
                          <div className="field">
                            <label htmlFor={`edit-start-${block.block_id}`} className="t-label">Starts on</label>
                            <input
                              id={`edit-start-${block.block_id}`}
                              readOnly={made && editIsOut(block.block_id)}
                              type="date"
                              value={editOf(block).starts_on}
                              onChange={(event) => updateEditForm(block.block_id, { starts_on: event.target.value })}
                              className="input"
                            />
                          </div>
                          <div className="field">
                            <label htmlFor={`edit-end-${block.block_id}`} className="t-label">Ends on</label>
                            <input
                              id={`edit-end-${block.block_id}`}
                              readOnly={made && editIsOut(block.block_id)}
                              type="date"
                              value={editOf(block).ends_on}
                              onChange={(event) => updateEditForm(block.block_id, { ends_on: event.target.value })}
                              className="input"
                            />
                          </div>
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-status-${block.block_id}`} className="t-label">Status</label>
                          <select
                            id={`edit-status-${block.block_id}`}
                            disabled={made && editIsOut(block.block_id)}
                            value={editOf(block).status}
                            onChange={(event) => updateEditForm(block.block_id, { status: event.target.value as BlockStatus })}
                            className="select"
                          >
                            {STATUSES.map((status) => (
                              <option key={status} value={status}>{STATUS_BADGE[status].label}</option>
                            ))}
                          </select>
                        </div>
                        <div className="flex flex-wrap gap-[var(--s3)]">
                          <button
                            type="button"
                            onClick={() => void saveEdit(block)}
                            /* ROUTE-1b: also held while a proposal saves and re-reads, so the
                               form cannot send a date the proposal has just replaced. */
                            disabled={editBusyId !== null || proposalBusyKey !== null || rereading}
                            className="btn disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {editIsOut(block.block_id) ? 'Saving…' : 'Save changes'}
                          </button>
                          <button type="button" onClick={() => closeEdit(block.block_id)} className="btn btn--ghost">
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => beginEdit(block)}
                        disabled={proposalBusyKey !== null || rereading}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Edit block
                      </button>
                    )}
                    {answerAt(block.block_id, 'edit')}

                    {/* WHAT THIS BLOCK IS TRYING TO MOVE.
                        One row per Full Spectrum domain, in the coach's own
                        words. Deliberately NOT summarised: there is no "3 of 5
                        complete", no proportion and no grade anywhere in this
                        panel, because whether a block went well is a coach's
                        judgment and a count is not it. */}
                    <div className={on('space-y-[var(--s3)] border-t border-[color:rgb(var(--brass-400-rgb)_/_.22)] pt-[var(--s3)]', s.last)}>
                      <button
                        type="button"
                        onClick={() => toggleObjectives(block.block_id)}
                        aria-expanded={openObjectivesId === block.block_id}
                        className="btn btn--ghost"
                      >
                        {openObjectivesId === block.block_id ? 'Hide objectives' : 'Objectives'}
                      </button>

                      {openObjectivesId === block.block_id && (
                        <div className={on('space-y-[var(--s4)]', s.panel)}>
                          {objectivesState[block.block_id] === 'loading' && (
                            <p className="t-muted m-0">Loading objectives...</p>
                          )}

                          {objectivesState[block.block_id] === 'unavailable' && (
                            <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                              This block&apos;s objectives could not be loaded. This is not a statement that
                              it has none — reload and try again before writing new ones.
                            </p>
                          )}

                          {objectivesState[block.block_id] === 'loaded'
                            && (objectivesByBlock[block.block_id] ?? []).length === 0 && (
                            <p className="t-muted m-0">
                              Nothing recorded yet. This block says what it is for; an objective says what
                              it is trying to move, one domain at a time.
                            </p>
                          )}

                          {objectivesState[block.block_id] === 'loaded'
                            && (objectivesByBlock[block.block_id] ?? []).length > 0 && (
                            <ul className={on('space-y-[var(--s3)] list-none p-0 m-0', s.aims)}>
                              {(objectivesByBlock[block.block_id] ?? []).map((item) => (
                                <li
                                  key={item.objective_id}
                                  className={on('rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s3)] space-y-[var(--s2)]', s.slip)}
                                >
                                  <div className="flex flex-wrap items-center gap-[var(--s3)]">
                                    <span className="t-label">{domainLabel(item.domain)}</span>
                                    <span className={`badge ${STATUS_BADGE[item.status].className}`}>
                                      {STATUS_BADGE[item.status].label}
                                    </span>
                                  </div>
                                  {/* The coach's sentence, read back exactly as
                                      written. Nothing parses it, classifies it
                                      or shortens it. */}
                                  <p className="t-body m-0 whitespace-pre-wrap">{item.objective}</p>
                                  {/* What sessions did for it, as coaches
                                      recorded it. It never moves the status
                                      below, which stays the coach's choice. */}
                                  <ObjectiveOutcomeHistory
                                    entries={(outcomesByBlock[block.block_id] ?? []).filter(
                                      (entry) => entry.objective_id === item.objective_id,
                                    )}
                                    state={outcomesStateByBlock[block.block_id]}
                                  />
                                  <div className="field">
                                    {/* "Objective status", not "Status": the
                                        new-block form above carries a Status
                                        field of its own, and several
                                        objectives can be on screen at once.
                                        A screen reader announcing four
                                        identical "Status" labels names none
                                        of them. */}
                                    <label htmlFor={`obj-status-${item.objective_id}`} className="t-label">
                                      Objective status
                                    </label>
                                    <select
                                      id={`obj-status-${item.objective_id}`}
                                      value={item.status}
                                      onChange={(event) => void moveObjective(
                                        block.block_id,
                                        item.objective_id,
                                        event.target.value as BlockStatus,
                                      )}
                                      disabled={objectiveMovingId !== null}
                                      className="select"
                                    >
                                      {STATUSES.map((status) => (
                                        <option key={status} value={status}>{STATUS_BADGE[status].label}</option>
                                      ))}
                                    </select>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}

                          {domainsState === 'unavailable' && (
                            <p className="m-0 text-[length:var(--t-md)] font-semibold text-[var(--restricted-ink)]">
                              The development domains could not be loaded, so there is nothing to choose
                              from. Reload before writing an objective.
                            </p>
                          )}

                          {domainsState === 'loaded' && domains.length > 0 && (
                            <form
                              onSubmit={(event) => void submitObjective(event, block.block_id)}
                              className={on('space-y-[var(--s3)]', s.fill)}
                            >
                              <div className="field">
                                <label htmlFor={`obj-domain-${block.block_id}`} className="t-label">
                                  Domain
                                </label>
                                <select
                                  id={`obj-domain-${block.block_id}`}
                                  disabled={made && objectiveSavingId === block.block_id}
                                  value={(objectiveForms[block.block_id] ?? EMPTY_OBJECTIVE_FORM).domain}
                                  onChange={(event) => updateObjectiveForm(block.block_id, { domain: event.target.value })}
                                  className="select"
                                >
                                  <option value="">Choose a domain</option>
                                  {domains.map((domain) => (
                                    <option key={domain} value={domain}>{domainLabel(domain)}</option>
                                  ))}
                                </select>
                              </div>
                              <div className="field">
                                <label htmlFor={`obj-text-${block.block_id}`} className="t-label">
                                  What this is trying to move
                                </label>
                                <textarea
                                  id={`obj-text-${block.block_id}`}
                                  readOnly={made && objectiveSavingId === block.block_id}
                                  value={(objectiveForms[block.block_id] ?? EMPTY_OBJECTIVE_FORM).objective}
                                  onChange={(event) => updateObjectiveForm(block.block_id, { objective: event.target.value })}
                                  rows={2}
                                  className="textarea"
                                  placeholder="In your own words."
                                />
                              </div>
                              <button
                                type="submit"
                                disabled={objectiveSavingId !== null}
                                className="btn disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {objectiveSavingId === block.block_id ? 'Saving…' : 'Add objective'}
                              </button>
                            </form>
                          )}
                        </div>
                      )}
                    </div>
                    {answerAt(block.block_id, 'objectives')}
                    </Part>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        </Part>
      </div>
    </RoleStandaloneView>
  );
}

/* One active block's proposed route changes (CAP-C-006): the change, the
   evidence it read, Apply (the ordinary edit) and Dismiss (this visit only). */
function RouteChangePanel({ blockId, blockTitle, proposals, inputsUnavailable, domains, drafts, busyKey, onDraft, onApply, onDismiss, made, held }: {
  readonly blockId: string;
  readonly blockTitle: string;
  readonly proposals: readonly RouteChangeProposal[];
  readonly inputsUnavailable: boolean;
  readonly domains: readonly string[];
  readonly drafts: Readonly<Record<string, { domain: string; objective: string }>>;
  readonly busyKey: string | null;
  readonly onDraft: (key: string, draft: { domain: string; objective: string }) => void;
  readonly onApply: (proposal: RouteChangeProposal) => void;
  readonly onDismiss: (key: string) => void;
  /** The new drawing. */
  readonly made: boolean;
  /** The blocks are being read again, so a proposal worked out from the old read waits. */
  readonly held: boolean;
}) {
  if (proposals.length === 0 && !inputsUnavailable) return null;
  const day = (value: string) => formatGymDay(value) ?? value;

  return (
    <section
      aria-label={`Proposed route changes: ${blockTitle}`}
      className={made ? s.proposed : 'rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s3)]'}
    >
      <p className="t-label m-0">Proposed route changes</p>
      <p className="t-muted m-0">
        Worked out from records already kept, by fixed date rules. Nothing changes until you apply one.
      </p>

      {inputsUnavailable && (
        <p className="t-muted m-0">
          Proposals unavailable: this athlete&apos;s gaps or objectives could not be read, so nothing is
          proposed from them.
        </p>
      )}

      {proposals.map((proposal) => {
        const change = proposal.change;
        const evidence = proposal.evidence;
        const busy = busyKey !== null || held;
        const draft = drafts[proposal.key];
        const domainId = `proposal-domain-${blockId}-${proposal.key}`;
        const textId = `proposal-text-${blockId}-${proposal.key}`;

        return (
          <div key={proposal.key} className={made ? s.slip : 'mat-leather--raised rounded-[var(--r-sm)] p-[var(--s3)] space-y-[var(--s2)]'}>
            {change.kind === 'set_ends_on' ? (
              <>
                <p className="t-body m-0 font-semibold">
                  {proposal.rule === 'extend_to_target' ? 'Extend to the event' : 'End on the event day'}
                  {`: end ${day(change.to)} instead of ${day(change.from)}.`}
                </p>
                <p className="t-muted m-0">
                  {`Evidence: this block is preparing for ${evidence.target_name} on ${day(evidence.target_date)} `}
                  {`(still planned), and it runs ${day(evidence.block_starts_on)} to ${day(evidence.block_ends_on)}.`}
                </p>
              </>
            ) : (
              <>
                <p className="t-body m-0 font-semibold">Add an objective for a confirmed gap.</p>
                <p className="t-muted m-0">
                  {`Evidence: a ${evidence.gap_type} gap (${evidence.severity}) recorded ${day(evidence.recorded_on)}, `}
                  {`on or after this block started ${day(evidence.block_starts_on)}, and no objective added since: `}
                  &ldquo;{evidence.gap_description}&rdquo;
                </p>
                <div className="field">
                  <label htmlFor={domainId} className="t-label">Domain for this objective</label>
                  <select
                    id={domainId}
                    disabled={made && busyKey === proposal.key}
                    value={draft?.domain ?? ''}
                    onChange={(event) => onDraft(proposal.key, {
                      domain: event.target.value,
                      objective: draft?.objective ?? change.objective_text,
                    })}
                    className="select"
                  >
                    <option value="">Choose a domain</option>
                    {domains.map((domain) => (
                      <option key={domain} value={domain}>{domainLabel(domain)}</option>
                    ))}
                  </select>
                  {domains.length === 0 && <p className="t-muted m-0">The domains could not be loaded; reload to add this.</p>}
                </div>
                <div className="field">
                  <label htmlFor={textId} className="t-label">Objective, saved as a draft</label>
                  <textarea
                    id={textId}
                    readOnly={made && busyKey === proposal.key}
                    value={draft?.objective ?? change.objective_text}
                    onChange={(event) => onDraft(proposal.key, {
                      domain: draft?.domain ?? '',
                      objective: event.target.value,
                    })}
                    rows={2}
                    className="textarea"
                    placeholder="In your own words."
                  />
                </div>
              </>
            )}
            <div className="flex flex-wrap gap-[var(--s2)]">
              <button
                type="button"
                onClick={() => onApply(proposal)}
                disabled={busy || (change.kind === 'add_objective'
                  && (!draft?.domain || !(draft.objective ?? change.objective_text).trim()))}
                className="btn disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busyKey === proposal.key
                  ? 'Saving…'
                  : change.kind === 'set_ends_on' ? 'Apply: change end date' : 'Apply: add draft objective'}
              </button>
              <button
                type="button"
                onClick={() => onDismiss(proposal.key)}
                disabled={busy}
                className="btn btn--ghost"
              >
                Dismiss
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
