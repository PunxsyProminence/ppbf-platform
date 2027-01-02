'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import AppNotesList, { type NotesAnswer, readNotesAnswer } from '@/components/AppNotesList';
import RoleSessionGate from '@/components/RoleSessionGate';
import WorkAxis from '@/components/WorkAxis';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import DrillLevels, { type ClosedState, WorkoutTopRules, closedCardsFrom, drillLevels, gymRulesApplyTo } from '@/components/drills/DrillLevels';
import { readReferenceInstruction } from '@/components/drills/drillInstructionRead';
import { type DrillLevelState, useDrillLevelState } from '@/components/drills/useDrillLevelState';
import { hasLevelThree, olderVersionWords } from '@/src/lib/drillLevels';
import { NOT_SET, humanizeContactLevel, orNotWritten, scaleLevelName } from '@/src/lib/drillPresentation';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED, templateSectionWords } from '@/src/lib/sessionScriptWords';
import type { ClosedCards } from '@/src/server/pilot/drillClosedCard';
import { HIDDEN_WORKOUT_TEMPLATE_IDS } from '@/src/shared/hiddenWorkoutTemplates';
import { issueOrder } from '@/src/lib/templateIssueOrder';
import MakeSessionScript from './MakeSessionScript';
import { clearOfTheBars } from '../class-plans/clearOfTheBars';
import s from './TemplatesRoom.module.css';
import TemplateEditForm, { type TemplateEditOutcome } from './TemplateEditForm';
import type {
  TemplateFieldDrafts,
  TemplateMarkedField,
  WorkoutTemplateItemWithDrillHead,
  WorkoutTemplateRow,
} from '@/src/server/pilot/workoutTemplates';
import ClusterNav from '@/components/ClusterNav';

// Browse over pilot.workout_templates, the first UI consumer of
// GET /api/pilot/workout-templates. The TEMPLATES are read-only by design --
// they are seeded reference data, not something a coach authors from the
// floor -- so this page offers no create, no edit, and no delete, and that
// absence is deliberate rather than unfinished.
//
// Two writes start from an open template, and neither writes a template.
// ISSUING it to an athlete (lane P7, #1401; POST
// /api/pilot/workout-templates/issue) writes assignments, and only after the
// coach confirms. See IssueToAthlete below. MAKING A SESSION SCRIPT from it
// (lane L1; POST /api/pilot/session-scripts) writes a script, which is then
// edited and delivered under Session Scripts. See MakeSessionScript.tsx.
//
// Layout, gating and honesty rules mirror /coach/session-scripts: a failed
// read is distinguished from an empty catalog, and durations render as
// minutes (a template is the same template at 4:00 and at 6:30).

// Type-only imports from the server module, so nothing server-side is pulled
// into this client bundle and the shapes cannot drift from the route's own.
type Template = WorkoutTemplateRow;
type TemplateItem = WorkoutTemplateItemWithDrillHead;

interface TemplateDetail {
  template: Template;
  items: TemplateItem[];
  /**
   * Names of the drills no coach of this gym has floor-tested (the detail
   * read's untested_drills). null: sent, but not checked (the issue's plan
   * could not run), never "none untested" (lane TPLSPEED-1, Overwatch point 1).
   */
  untestedDrills: string[] | null;
  /**
   * The steps an issue would refuse, from the issue's own plan (the detail
   * read's refused_drills; lane U1, U1-ISSUE). undefined: not sent to this
   * reader. null: the check could not run.
   */
  refusedDrills?: RefusedDrill[] | null;
  /** Each step's closed lines (lane RH-1 PR b); null when not read, and each card says so. */
  closedCards: ClosedCards | null;
  /** Which shown fields are still AI drafts (lane ED-UI PR3): sent to coaches and admins only; undefined when not sent. */
  fieldDrafts?: TemplateFieldDrafts;
}

// ---------------------------------------------------------------------------
// ISSUE TO ATHLETE.
//
// One action: pick an athlete this coach can reach, confirm, and every step
// of the open template becomes an assignment (the server does it in one
// transaction, or not at all). What comes back is shown as it is:
//   - issued: how many Coach Cards, and any drill the gym adopted on the way;
//   - refused: the server's sentence and every drill it named, with the reason;
//   - a training hold: said beside the result. The issue was NOT blocked
//     (OD-2026-10-06-024 ruling 1, warn only), and no other warning is added.
//
// THE SCREEN NEVER SAYS "NOTHING WAS ISSUED" UNLESS THE SERVER SAID SO. The
// route answers 201 only after its transaction has committed, and nothing
// stops the same template being issued twice, so a coach told "nothing was
// issued" issues again and the athlete gets every card twice. Four answers,
// kept apart:
//   - 201: issued, always -- even when the body cannot be read;
//   - 200 saying `already_issued`: this press repeated one that had gone
//     through (see the request key below); issued once, and said so;
//   - 400 / 401 / 403 / 404 / 409: the server refused before or inside the
//     write, so nothing was issued, and the screen says so;
//   - anything else (no answer, a 5xx, a status this screen does not know):
//     UNKNOWN, said as unknown, with where to look before trying again.
//
// THE ATHLETE GETS THE WORKOUT'S SHAPE (#1419): each step is still its own
// assignment, and the issue keeps each step's block, order, scale level,
// contact level and note. The athlete's screen draws them as one workout,
// without the step note (STEPNOTE-1) and with a scale level only when one was
// set. The result says so. It says nothing about the Coach Cards screen: that
// screen lists a coach's own issues the same way, but an admin can issue here
// too, and an admin's issue is on nobody's Coach Cards screen.
//
// ONE PRESS, ONE ISSUE. Each issue is sent with a request key: a random id
// kept for that template and athlete until the server says what became of
// THAT request (issued, already issued, or the key refused as used for another
// workout). When a press gets no answer and the coach presses again, the same
// key goes out, and the server answers with the first issue instead of issuing
// twice. Every other answer keeps the key, a refusal included: a 400, 401,
// 403, 404 or any other 409 refuses THIS press and says nothing about an
// earlier one that may have landed. Keeping a key that names nothing costs
// nothing; the next press simply issues under it. One consequence, kept on
// purpose: after a press with no answer, the next press for that athlete is
// treated as the retry even if the coach meant a second issue, and says so;
// the press after that is a new issue.
//
// THE KEYS LIVE IN THE PAGE, NOT IN THE ISSUE CONTROL. The control is taken
// down whenever another template is opened, and a coach whose press got no
// answer may well open another template and come back. So the page holds the
// keys, by template AND athlete, and hands them to whichever control is up:
// coming back sends the same key. They last as long as the page does. A full
// reload still starts again, so the "check before trying again" sentences
// below stay as they are.
//
// data-surface="kiosk" (Law 5): a coach does this on a tablet between rounds,
// so the controls sit on the 55px tap floor and the 19.1px type floor. The
// picker also wears input--kiosk, because the unlayered `.select` min-height
// outranks the layered kiosk rule.
// ---------------------------------------------------------------------------

interface ReachableAthlete {
  athlete_id: string;
  full_name: string;
}

function isReachableAthlete(value: unknown): value is ReachableAthlete {
  if (value === null || typeof value !== 'object') return false;
  const athlete = value as Record<string, unknown>;
  return typeof athlete.athlete_id === 'string' && typeof athlete.full_name === 'string';
}

// The scope labels the progression screen prints for the same warning.
const HOLD_SCOPE_LABEL: Record<string, string> = {
  all_training: 'ALL TRAINING',
  contact_only: 'CONTACT WORK',
  conditioning_only: 'CONDITIONING',
};

type HoldNote = { scopeLabel: string } | 'unreadable' | null;

/** The `hold_warning` an issue answer carries, checked before it is drawn. */
function holdNoteFrom(value: unknown): HoldNote {
  // Absent is "not held". Anything PRESENT this screen cannot read as a hold
  // is not drawn as one, and is not "not held" either: it is unknown.
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') return 'unreadable';
  const scope = (value as Record<string, unknown>).scope;
  if (typeof scope !== 'string' || !Object.prototype.hasOwnProperty.call(HOLD_SCOPE_LABEL, scope)) return 'unreadable';
  return { scopeLabel: HOLD_SCOPE_LABEL[scope] };
}

/** One refused drill as this screen draws it, whatever shape the answer had. */
interface RefusedDrill {
  name: string;
  steps: number[];
  reason: string;
}

// Checked rather than cast: a refusal is the answer the coach most needs to
// read, and one malformed entry must not take the whole page down with it.
function refusedDrillsFrom(value: unknown): RefusedDrill[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (entry === null || typeof entry !== 'object') return [];
    const drill = entry as Record<string, unknown>;
    return [{
      name: typeof drill.name === 'string' && drill.name.trim() !== '' ? drill.name : 'A step with no name',
      steps: Array.isArray(drill.steps) ? drill.steps.filter((step): step is number => typeof step === 'number') : [],
      reason: typeof drill.reason === 'string' ? drill.reason : '',
    }];
  });
}

/** The refused drills, drawn the same before Issue and after Confirm. */
function RefusedDrillList({ drills }: { readonly drills: readonly RefusedDrill[] }) {
  return (
    <ul className="flex flex-col gap-[var(--s2)]">
      {drills.map((drill, index) => (
        // Index key: the list is drawn once per answer and never reordered.
        <li key={index} className="t-body">
          <span className="font-semibold">{drill.name}</span>
          {drill.steps.length > 0 && ` (${drill.steps.length === 1 ? 'step' : 'steps'} ${drill.steps.join(', ')})`}
          {drill.reason !== '' && `: ${drill.reason}`}
        </li>
      ))}
    </ul>
  );
}

function namedDrills(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((drill) => {
    const name = (drill as { name?: unknown } | null)?.name;
    return typeof name === 'string' && name.trim() !== '' ? [name] : [];
  });
}

/**
 * The plain statement of which drills no coach of this gym has floor-tested
 * (Jason, 2026-10-11: "B", issue #1473). Body text, not a warning: it stops
 * nothing and asks for nothing. Wording PROPOSED for Jason's look.
 */
function untestedSentence(names: readonly string[]): string {
  return names.length === 1
    ? `This drill has not been floor-tested by a coach of this gym: ${names[0]}.`
    : `These drills have not been floor-tested by a coach of this gym: ${names.join(', ')}.`;
}

/**
 * Said before issuing when the issue's plan could not run, so neither list was
 * read (lane TPLSPEED-1, Overwatch point 1): silence in the confirm step must
 * not read as "every drill floor-tested". One sentence, in untestedSentence's
 * words, as OD-2026-10-11-005 has the coach told before issuing.
 */
const NOT_CHECKED_BEFORE_ISSUE =
  'Whether every step can be issued, and which drills have not been floor-tested by a coach of this gym, '
  + 'could not be checked. Issuing will check again and name them.';

/** How many cards the answer says it made, or null when it does not say. */
function cardCountFrom(payload: Record<string, unknown>): number | null {
  if (Array.isArray(payload.steps)) return payload.steps.length;
  const created = payload.created;
  const assignments = created !== null && typeof created === 'object' ? (created as Record<string, unknown>).assignments : undefined;
  return typeof assignments === 'number' ? assignments : null;
}

/**
 * The request keys of the issues that have no settled answer yet, held by the
 * page (see ONE PRESS, ONE ISSUE above). Null marks an issue whose key could
 * not be made.
 */
type RequestKeys = Map<string, string | null>;

/** One template issued to one athlete: what a request key belongs to. */
function requestKeyFor(templateId: string, athleteId: string): string {
  return JSON.stringify([templateId, athleteId]);
}

/**
 * The pending key also lives in this tab's session storage, so a reload after a
 * lost reply retries with the SAME key (26B-F6). Only a random id is stored.
 * Every call is guarded: where storage is blocked or full, the in-memory Map
 * above is all there is, as before.
 */
const PENDING_KEY_PREFIX = 'ppbf.workoutIssueKey:';

function storedRequestKey(issueOf: string): string | null {
  try {
    const value = globalThis.sessionStorage?.getItem(PENDING_KEY_PREFIX + issueOf) ?? null;
    // The server's own limits: not blank, at most 200 characters.
    return value !== null && value.trim() !== '' && value.length <= 200 ? value : null;
  } catch {
    return null;
  }
}

function storeRequestKey(issueOf: string, key: string | null): void {
  try {
    if (key === null) globalThis.sessionStorage?.removeItem(PENDING_KEY_PREFIX + issueOf);
    else globalThis.sessionStorage?.setItem(PENDING_KEY_PREFIX + issueOf, key);
  } catch {
    // Blocked or full: the key stays in memory only.
  }
}

/** A new request key, or null where the browser cannot make a random id (then none is sent). */
function newRequestKey(): string | null {
  return typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : null;
}

type IssueOutcome =
  | {
    kind: 'issued'; athleteName: string; cards: number | null; adopted: string[]; updated?: string[]; untested?: string[];
    hold: HoldNote; already?: boolean;
    // P14 notes on a sparring-level workout (lane BB2-FU, FU-7; plan PR #2379 Q2 A).
    // Absent below sparring; 'not_checked' when the answer said null.
    notes?: NotesAnswer;
  }
  // A 201 whose body could not be read: the cards exist, the details do not.
  | { kind: 'issued_unread'; athleteName: string }
  | { kind: 'refused'; message: string; drills: RefusedDrill[] }
  | { kind: 'failed'; message: string };

const NOTHING_ISSUED = 'Nothing was issued.';
const ISSUE_FAILED = `The template could not be issued. ${NOTHING_ISSUED}`;
const ISSUE_NOT_FOUND =
  `That athlete or template could not be found, or you can no longer reach that athlete. ${NOTHING_ISSUED}`;
const ISSUE_SIGNED_OUT = `You are signed out, so nothing was issued. Sign in again.`;
const ISSUE_NOT_ALLOWED = `This account may not issue templates. ${NOTHING_ISSUED}`;
// No answer came back, so this screen does not know which way it went.
const ISSUE_NO_ANSWER =
  'No answer came back, so this template may or may not have been issued. '
  + "Check the athlete's Coach Cards before trying again.";
// An answer came back that does not say which way it went.
const ISSUE_UNKNOWN =
  'This screen could not tell whether the template was issued. '
  + "Check the athlete's Coach Cards before trying again.";
const ATHLETES_FAILED = 'The athletes could not be loaded. This is a failure to load, not an empty list of athletes.';

/** The server's own sentence for a refusal it made before or inside the write. */
function refusedBeforeWriting(payload: Record<string, unknown> | null): string {
  const said = typeof payload?.error === 'string' ? payload.error.trim() : '';
  if (said === '') return ISSUE_FAILED;
  if (/nothing was issued/i.test(said)) return said;
  return `${/[.!?]$/.test(said) ? said : `${said}.`} ${NOTHING_ISSUED}`;
}

// An ordinary refusal or failure, boxed so it never reads as the success beside
// it. Brass and bone, NOT the medical-stop colour: --locked means a medical
// stop and nothing else (AGENT_KERNEL.md, OD-2026-09-29-001). The words carry
// the meaning.
const ALERT_TEXT = 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]';

function IssueToAthlete({
  template,
  untestedDrills,
  refusedDrills,
  athletes,
  athletesFailed,
  onReloadAthletes,
  onRecheck,
  recheckBlocked,
  onBusyChange,
  requestKeys,
}: {
  readonly template: Template;
  /** Named in the confirm step before issuing; the result names the server's own list after. null: not checked. */
  readonly untestedDrills: readonly string[] | null;
  /** Steps the issue would refuse, read with the template; see TemplateDetail. */
  readonly refusedDrills?: readonly RefusedDrill[] | null;
  /**
   * The athletes this coach may act on, read by the page beside the template
   * (lane TPLSPEED-1): null until that read answers, so "still loading" is
   * never drawn as "nobody".
   */
  readonly athletes: readonly ReachableAthlete[] | null;
  /** The read failed: an empty list here is a failure, not "no athletes". */
  readonly athletesFailed: boolean;
  /** Reads the athletes again (the failed state's Try again). */
  readonly onReloadAthletes: () => void;
  /** Reads the template again, so a step fixed elsewhere is seen (the open button is off while it is open). */
  readonly onRecheck: () => void;
  /** True while a session plan is being made below: a re-read would unmount it and lose the answer. */
  readonly recheckBlocked: boolean;
  /** Told while an issue is running, so the page can keep this control mounted until it answers. */
  readonly onBusyChange: (busy: boolean) => void;
  /** The page's keys of unsettled issues: they outlive this control. */
  readonly requestKeys: { readonly current: RequestKeys };
}) {
  const [athleteId, setAthleteId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<IssueOutcome | null>(null);

  // Where focus goes after each step. Each step replaces what was on screen,
  // so without this a keyboard or screen-reader user is dropped at the top of
  // the page with nothing read out.
  const [focusOn, setFocusOn] = useState<'confirm' | 'result' | 'issue' | null>(null);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const issueButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusOn === 'confirm') confirmRef.current?.focus();
    if (focusOn === 'result') resultRef.current?.focus();
    if (focusOn === 'issue') issueButtonRef.current?.focus();
  }, [focusOn]);

  const chosen = (athletes ?? []).find((athlete) => athlete.athlete_id === athleteId) ?? null;

  const issue = async () => {
    // No second send while one runs: every control below is disabled on
    // `busy`, and React re-renders between two taps, so the button is already
    // dead when a second tap arrives.
    if (!chosen) return;
    // The earlier result goes only now, when a new issue is actually sent. A
    // stray tap on Issue followed by Cancel must not erase "Issued to ...".
    setOutcome(null);
    setBusy(true);
    onBusyChange(true);
    // The key of this template's issue to this athlete, or a new one. It is
    // kept through every answer that does not say what became of this request.
    const keys = requestKeys.current;
    const issueOf = requestKeyFor(template.template_id, chosen.athlete_id);
    if (!keys.has(issueOf)) {
      // After a reload the Map is empty; the stored key is the same press.
      const kept = storedRequestKey(issueOf);
      const made = kept ?? newRequestKey();
      keys.set(issueOf, made);
      if (kept === null) storeRequestKey(issueOf, made);
    }
    const requestKey = keys.get(issueOf) ?? null;
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/workout-templates/issue`, {
          credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            template_id: template.template_id,
            athlete_id: chosen.athlete_id,
            ...(requestKey ? { request_key: requestKey } : {}),
          }),
        });
      } catch {
        setOutcome({ kind: 'failed', message: ISSUE_NO_ANSWER });
        return;
      }
      const parsed: unknown = await response.json().catch(() => null);
      const payload = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;

      // Only an answer about THIS request ends it, so that the next press for
      // this athlete is a new issue with a new key: it was issued, it had
      // already been issued, or its key was refused as another workout's.
      const settled = response.status === 201
        || (response.status === 200 && payload?.already_issued === true)
        || (response.status === 409 && payload?.code === 'WORKOUT_ISSUE_REQUEST_KEY_REUSED');
      if (settled) {
        keys.delete(issueOf);
        storeRequestKey(issueOf, null);
      }

      if (response.status === 200 && payload?.already_issued === true) {
        // An earlier press of this same issue went through; this one wrote
        // nothing. Issued once.
        setOutcome({
          kind: 'issued',
          athleteName: chosen.full_name,
          cards: typeof payload.step_count === 'number' ? payload.step_count : null,
          adopted: [],
          hold: holdNoteFrom(payload.hold_warning),
          already: true,
          // A repeat answers app_notes null: the first answer carried the notes.
          ...('app_notes' in payload ? { notes: readNotesAnswer(payload.app_notes) } : {}),
        });
      } else if (response.status === 201) {
        // Committed, whatever else is true. An unreadable body loses the
        // details, never the fact.
        setOutcome(payload
          ? {
            kind: 'issued',
            athleteName: chosen.full_name,
            cards: cardCountFrom(payload),
            adopted: namedDrills(payload.adopted_drills),
            updated: namedDrills(payload.updated_drills),
            untested: namedDrills(payload.untested_drills),
            hold: holdNoteFrom(payload.hold_warning),
            ...('app_notes' in payload ? { notes: readNotesAnswer(payload.app_notes) } : {}),
          }
          : { kind: 'issued_unread', athleteName: chosen.full_name });
      } else if (response.status === 409 && payload?.code === 'WORKOUT_TEMPLATE_ISSUE_REFUSED') {
        setOutcome({
          kind: 'refused',
          message: typeof payload.error === 'string' ? payload.error : NOTHING_ISSUED,
          drills: refusedDrillsFrom(payload.drills),
        });
      } else if (response.status === 404) {
        setOutcome({ kind: 'failed', message: ISSUE_NOT_FOUND });
      } else if (response.status === 401) {
        setOutcome({ kind: 'failed', message: ISSUE_SIGNED_OUT });
      } else if (response.status === 403) {
        setOutcome({ kind: 'failed', message: ISSUE_NOT_ALLOWED });
      } else if (response.status === 400 || response.status === 409) {
        // The server's own sentence: a template no longer in use, a drill
        // retired in the meantime, a library that changed mid-issue.
        setOutcome({ kind: 'failed', message: refusedBeforeWriting(payload) });
      } else {
        // A 5xx or a status this screen does not know. A server error's text
        // is not repeated, and it is not read as "nothing happened".
        setOutcome({ kind: 'failed', message: ISSUE_UNKNOWN });
      }
    } catch {
      // Anything thrown after the request left: the write may have landed.
      setOutcome({ kind: 'failed', message: ISSUE_UNKNOWN });
    } finally {
      setBusy(false);
      onBusyChange(false);
      setConfirming(false);
      setFocusOn('result');
    }
  };

  const cardsLine = outcome?.kind === 'issued'
    ? (outcome.cards === null
      ? `Issued to ${outcome.athleteName}. The number of Coach Cards could not be read.`
      : `Issued to ${outcome.athleteName}: ${outcome.cards} Coach ${outcome.cards === 1 ? 'Card' : 'Cards'}.`)
    : '';
  // Said only when this press repeated one that had already gone through. It
  // speaks of this press, not of a total: the coach may have issued this
  // template to this athlete before, on purpose.
  const alreadyLine = 'Your earlier try had gone through. This press did not issue it again.';

  return (
    <div
      data-surface="kiosk"
      className="mt-[var(--s5)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]"
    >
      <h3 className="t-command text-[length:var(--t-md)]">Issue to athlete</h3>

      {athletes === null && <p className="t-body mt-[var(--s3)]">Loading athletes...</p>}

      {athletes !== null && athletesFailed && (
        <div role="alert" className="mt-[var(--s3)] flex flex-col gap-[var(--s3)]">
          <p className={ALERT_TEXT}>{ATHLETES_FAILED}</p>
          <button
            type="button"
            className="btn btn--ghost btn--kiosk"
            onClick={onReloadAthletes}
          >
            Try again
          </button>
        </div>
      )}

      {athletes !== null && !athletesFailed && athletes.length === 0 && (
        <p className="t-body mt-[var(--s3)]">You have no athletes you can issue this to.</p>
      )}

      {athletes !== null && athletes.length > 0 && (
        <div className="mt-[var(--s3)] flex flex-col gap-[var(--s3)]">
          <label className="t-label" htmlFor="issue-athlete">Athlete</label>
          <select
            id="issue-athlete"
            className="select input--kiosk"
            value={athleteId}
            disabled={busy}
            onChange={(event) => {
              // A new choice is a new question: the confirm step and any
              // earlier result belong to the athlete picked before.
              setAthleteId(event.target.value);
              setConfirming(false);
              setOutcome(null);
              // So the next Issue tap moves focus again even if the last
              // thing focused was also the confirm sentence.
              setFocusOn(null);
            }}
          >
            <option value="">Choose an athlete</option>
            {athletes.map((athlete) => (
              <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
            ))}
          </select>

          {/* BEFORE ISSUE, what the issue would refuse (lane U1, U1-ISSUE;
              Overwatch Q-ISSUE A). Every refusal stops the whole issue, so
              while any step would be refused the button is off and says why;
              the reasons are the issue's own. Drill-level only: a refusal
              that depends on the athlete chosen still comes after Confirm. */}
          {refusedDrills && refusedDrills.length > 0 && (
            <div className="flex flex-col gap-[var(--s2)]">
              <p className={ALERT_TEXT}>These steps would be refused if you issue now:</p>
              <RefusedDrillList drills={refusedDrills} />
              <p className="t-body">Fix the steps above first; nothing would be issued.</p>
              {/* A drill fixed in another tab is not seen until the template is
                  read again, and this template's own open button is off while
                  it is open (review A). */}
              <button type="button" className="btn btn--ghost w-fit" disabled={recheckBlocked || busy} onClick={onRecheck}>
                Check again
              </button>
            </div>
          )}
          {(refusedDrills === null || untestedDrills === null) && (
            <p className="t-body">{NOT_CHECKED_BEFORE_ISSUE}</p>
          )}

          {/* Stays in its place, disabled, while the confirm step is open: a
              second tap on the same spot then lands on a dead button, never
              on Confirm. */}
          <button
            ref={issueButtonRef}
            type="button"
            className="btn btn--kiosk"
            disabled={!chosen || busy || confirming || (refusedDrills?.length ?? 0) > 0}
            onClick={() => {
              setConfirming(true);
              setFocusOn('confirm');
            }}
          >
            Issue to athlete
          </button>

          {confirming && chosen && (
            <div className="flex flex-col gap-[var(--s3)]">
              <p ref={confirmRef} tabIndex={-1} className="t-body font-semibold">
                Issue {template.name} to {chosen.full_name} as one workout?
              </p>
              {untestedDrills && untestedDrills.length > 0 && <p className="t-body">{untestedSentence(untestedDrills)}</p>}
              <button
                type="button"
                className="btn btn--kiosk"
                disabled={busy}
                aria-busy={busy}
                onClick={() => void issue()}
              >
                {busy ? 'Issuing...' : 'Confirm issue'}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--kiosk"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  setFocusOn('issue');
                }}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {/* The result. Focus is sent here when an answer lands. The status
          region is always mounted, so what is put into it is announced. */}
      <div ref={resultRef} tabIndex={-1} className="mt-[var(--s4)]">
        <div role="status" className="flex flex-col gap-[var(--s2)]">
          {outcome?.kind === 'issued' && (
            <>
              <p className="t-body font-semibold">{cardsLine}</p>
              {outcome.already && <p className="t-body">{alreadyLine}</p>}
              <p className="t-body">
                The athlete sees this as one workout: each step in your order, with its block and contact level,
                and scale level when set. Step notes are not sent to the athlete.
              </p>
              {outcome.adopted.length > 0 && (
                <p className="t-body">Adopted for this gym: {outcome.adopted.join(', ')}.</p>
              )}
              {/* A drill the gym already ran, moved to the newer version a step
                  names (OD-2026-10-08-008 D1). Wording PROPOSED for Jason's look. */}
              {outcome.updated && outcome.updated.length > 0 && (
                <p className="t-body">Moved to the newer version: {outcome.updated.join(', ')}.</p>
              )}
              {outcome.untested && outcome.untested.length > 0 && (
                <p className="t-body">{untestedSentence(outcome.untested)}</p>
              )}
              {/* OD-2026-10-06-024 ruling 1: told beside the action, after the
                  fact, and nothing was blocked. The progression screen's wording. */}
              {outcome.hold !== null && outcome.hold !== 'unreadable' && (
                <p className="t-body font-semibold">
                  This athlete has an active training hold ({outcome.hold.scopeLabel}). Issuing was NOT blocked;
                  confirm the hold&apos;s scope covers these drills.
                </p>
              )}
              {outcome.hold === 'unreadable' && (
                <p className="t-body font-semibold">
                  Whether this athlete is under a training hold could not be read; check the training holds record.
                </p>
              )}
            </>
          )}
          {outcome?.kind === 'issued_unread' && (
            <p className="t-body font-semibold">
              Issued to {outcome.athleteName}, but the details could not be read here. Check the athlete&apos;s
              Coach Cards rather than issuing it again.
            </p>
          )}
        </div>

        {/* P14 notes (lane BB2-FU, FU-7): information after the issue, never a
            hold, outside the status region so the cards are not read out twice.
            An answer that could not be read says the notes could not be checked. */}
        {outcome?.kind === 'issued' && outcome.notes && (
          <div className="mt-[var(--s3)]" data-testid="issue-app-notes">
            <AppNotesList answer={outcome.notes} />
          </div>
        )}
        {outcome?.kind === 'issued_unread' && (
          <div className="mt-[var(--s3)]" data-testid="issue-app-notes">
            <AppNotesList answer="not_checked" />
          </div>
        )}

        {outcome?.kind === 'refused' && (
          <div role="alert" className="flex flex-col gap-[var(--s2)]">
            <p className={ALERT_TEXT}>{outcome.message}</p>
            <RefusedDrillList drills={outcome.drills} />
          </div>
        )}

        {outcome?.kind === 'failed' && (
          <p role="alert" className={ALERT_TEXT}>{outcome.message}</p>
        )}
      </div>
    </div>
  );
}

/**
 * Minutes the source sheet gives a contact item, kept in the item's details because the duration
 * column holds none above light technical (OD-2026-11-17-002). Information only: nothing times,
 * issues or presets them.
 */
function sheetMinutes(item: TemplateItem): number | null {
  const minutes = item.details?.duration_minutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : null;
}

/**
 * The item's name: its drill's name when it links one; else its typed text; else the title its
 * source sheet gives it (details.block_title, then details.phase, lane YR). A drill named WITH
 * text shows the text under the name (itemText), so neither hides the other.
 */
function itemName(item: TemplateItem): string {
  const sheet = item.details ?? {};
  const title = typeof sheet.block_title === 'string' ? sheet.block_title : typeof sheet.phase === 'string' ? sheet.phase : null;
  if (item.drill_id !== null) return item.head_drill_name ?? item.drill_id;
  return item.free_text_drill ?? title ?? 'Unnamed drill';
}

/** Text an item gives beside its linked drill (a dosage, a set), shown under the drill's name. */
function itemText(item: TemplateItem): string | null {
  return item.drill_id !== null && (item.free_text_drill ?? '').trim() !== '' ? item.free_text_drill : null;
}

/** The item's other source-sheet fields (details), as written, for the "From the sheet" list. */
const SHEET_SHOWN_ELSEWHERE = new Set(['duration_minutes']);
function sheetFields(item: TemplateItem): [string, unknown][] {
  return Object.entries(item.details ?? {}).filter(([key, value]) => !SHEET_SHOWN_ELSEWHERE.has(key) && value !== null && value !== '');
}

function sheetText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(sheetText).join('\n');
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([key, entry]) => `${key}:\n${sheetText(entry)}`).join('\n');
  }
  return String(value);
}

/** What one item prescribes, from the nullable columns it actually has. */
function itemPrescription(item: TemplateItem): string {
  const parts: string[] = [];
  if (item.duration_minutes !== null) parts.push(`${item.duration_minutes} min`);
  if (item.rep_count !== null) parts.push(`${item.rep_count} reps`);
  return parts.join(', ');
}

/**
 * A template row's facts line from what it has; it never reads "null min". A length may be not set
 * (Jason, 2026-12-04; lane NOTSET), and the line says so. session_type and intent stay NOT NULL
 * (OD-2026-11-17-001), so a blank session type is the one part a stored template can leave empty.
 */
function templateFacts(template: Template): string {
  return [
    template.session_type.replace(/_/g, ' '),
    template.age_band.replace(/_/g, ' ').toLowerCase(),
    template.duration_minutes === null ? `length ${NOT_SET}` : `${template.duration_minutes} min`,
  ].filter((part) => part.trim() !== '').join(' -- ');
}

/**
 * Does a template match what the coach typed in "Find a template"? Every word
 * typed must appear somewhere in the template's name, intent, session type,
 * age group or difficulty, in any order and any case. An empty box matches all.
 * (Staging dry run, 2026-11-19: about 130 templates in one list, no way to look one up.)
 */
function templateMatches(template: Template, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) return true;
  const hay = [template.name, template.intent, template.session_type, template.age_band, template.difficulty ?? '']
    .join(' ')
    .replace(/_/g, ' ')
    .toLowerCase();
  return words.every((word) => hay.includes(word));
}

// THE STAFF AI-DRAFT MARK (OW25-57, OD-2026-11-19-012: coaches and admins only; lane ED-UI PR3, Q5 = A).
// The route sends field_drafts to a coach or organization admin alone. Beside each drafted field; a
// labelled version's unchecked field says so; a version with no label row says so once (Q4 = A).
// The 6e mark and words (sessionScriptWords.ts). The words take --bone-200, the design system's
// lift for a small voice on lit leather (OD-2026-10-02-010), inline: .t-label is unlayered.
const LIFT = { color: 'var(--bone-200)' } as const;

function DraftMark({ state }: { state: boolean | null | undefined }) {
  if (state === false) return null;
  if (state === true) return <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>;
  return <span className="ml-[var(--s2)] text-[length:var(--t-md)] normal-case tracking-normal" style={LIFT}>({DRAFT_NOT_CHECKED})</span>;
}

// "LOOKS RIGHT" (OW25-55; lane ED-UI PR4): every field marked here is one the form can change (Q3 = A).
interface LooksRightPress { onPress: (field: TemplateMarkedField) => void; disabled: boolean }
// The Edit form's words for a save (TemplateEditForm.tsx).
const LOOKS_RIGHT_FAILED = 'The template could not be saved.';
const LOOKS_RIGHT_UNKNOWN = 'It is not known whether this change was saved.';
const TEMPLATE_FIELD_LABEL: Record<TemplateMarkedField, string> = {
  name: 'Name', session_type: 'Session type', difficulty: 'Difficulty', age_band: 'Age group', duration_minutes: 'Minutes',
  intent: 'Intent', requires_coach_authorization: 'Coach authorization', coach_notes: 'Coach notes', items: 'The blocks',
};

function draftMark(detail: TemplateDetail, field: TemplateMarkedField, press?: LooksRightPress) {
  if (detail.fieldDrafts?.labelled !== true) return null;
  const state = detail.fieldDrafts[field];
  return (
    <>
      <DraftMark state={state} />
      {state === true && press && (
        <span data-surface="kiosk" className="inline-block mb-[var(--s2)]">
          <button type="button" className="btn btn--secondary ml-[var(--s2)]" aria-label={`Looks right: ${TEMPLATE_FIELD_LABEL[field]}`}
            onClick={() => press.onPress(field)} disabled={press.disabled}>
            Looks right
          </button>
        </span>
      )}
    </>
  );
}

// draftMark as a component: the press reaches it as a prop, not during the page's render.
function FieldMark({ detail, field, press }: { detail: TemplateDetail; field: TemplateMarkedField; press?: LooksRightPress }) {
  return draftMark(detail, field, press);
}

/** The opened template's fields as a short list (Q5 = A), each with its mark. The name is the heading. */
function TemplateFacts({ detail, press }: { detail: TemplateDetail; press?: LooksRightPress }) {
  const { template, fieldDrafts } = detail;
  const facts: Array<[TemplateMarkedField, string, string]> = [
    ['session_type', 'Session type', template.session_type.replace(/_/g, ' ')],
    ['difficulty', 'Difficulty', template.difficulty ?? NOT_SET],
    ['age_band', 'Age group', orNotWritten(template.age_band.replace(/_/g, ' '))],
    ['duration_minutes', 'Minutes', template.duration_minutes === null ? NOT_SET : String(template.duration_minutes)],
    ['intent', 'Intent', orNotWritten(template.intent)],
    ['requires_coach_authorization', 'Coach authorization', template.requires_coach_authorization ? 'Required' : 'Not required'],
  ];
  return (
    <div className="mt-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
      {fieldDrafts && fieldDrafts.labelled !== true && <p className="t-body mb-[var(--s2)]" style={LIFT}>({DRAFT_NOT_CHECKED})</p>}
      {/* On a phone each label sits over its value, so a value keeps the width to read in. */}
      <dl className="grid grid-cols-1 items-baseline gap-x-[var(--s3)] gap-y-[var(--s1)] sm:grid-cols-[max-content_minmax(0,1fr)] sm:gap-y-[var(--s2)]">
        {facts.map(([field, label, value]) => (
          <div key={field} className="contents">
            <dt className="t-label" style={LIFT}>{label}</dt>
            <dd className="t-body text-[color:var(--bone-300)]">{value}{draftMark(detail, field, press)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A step's key in the page's level state: the template, the item and the drill version it opens. */
function stepKey(templateId: string, item: TemplateItem): string {
  return JSON.stringify([templateId, item.item_id, item.drill_id]);
}
function stepDrillOf(key: string): string {
  return String((JSON.parse(key) as unknown[])[2]);
}

/**
 * One template step, closed until opened (lane RH-1 PR b). Closed: the step, the name, the prescription,
 * the contact level as stored (the drill's and the chosen scale level's beside it where different, named),
 * whether an older version is used, the sign-off and the drill's own stop rules with their AI-draft mark.
 * "Do it" adds the item's own lines and the coach's read of the drill version the step names; "Fix it,
 * scale it" adds errors, corrections, what to avoid, the other scale levels and the sheet's fields.
 */
function TemplateStepCard({ templateId, item, closed, levels }: {
  templateId: string;
  item: TemplateItem;
  closed: ClosedCards | null;
  levels: DrillLevelState;
}) {
  const key = stepKey(templateId, item);
  const name = itemName(item);
  const typed = item.drill_id === null;
  const lines = typed ? undefined : closed?.cards[item.drill_id as string];
  const closedState: ClosedState = typed ? { shape: 'free_text' }
    : closed === null ? { shape: 'not_read' }
      : lines ? { shape: 'lines', lines } : { shape: 'no_instruction' };
  const chosenScale = item.scale_level;
  const scaleLines = lines?.scale_levels.map((level) => ({ level: level.level, isStartingPoint: level.is_starting_point })) ?? [];
  const levelThree = closedState.shape === 'lines' ? hasLevelThree(closedState.lines.level_three_text, scaleLines, chosenScale)
    : closedState.shape === 'not_read';
  const chosenContact = lines?.scale_levels.find((level) => level.level === chosenScale)?.contact_level;
  // A typed step has no drill, so no contact level (brief item 9; Overwatch answer 3 on #2807).
  const contact = typed ? <p>Contact level: not set</p> : (
    <>
      <p>Contact: {humanizeContactLevel(item.contact_level)}</p>
      {lines && lines.contact_level !== item.contact_level && <p>Drill&apos;s contact level: {humanizeContactLevel(lines.contact_level)}</p>}
      {chosenScale && chosenContact && chosenContact !== item.contact_level && (
        <p>Contact at {scaleLevelName(chosenScale)}: {humanizeContactLevel(chosenContact)}</p>
      )}
      {/* Said, not fixed: the server never repoints an item (workoutTemplates.ts), so the coach decides. */}
      {item.uses_older_drill_version && <p>Uses an older drill version.</p>}
    </>
  );
  const shownContact = [typed ? null : item.contact_level, lines?.contact_level, chosenContact]
    .filter((level): level is string => typeof level === 'string');
  const read = levels.readOf(key);
  const { startRead: startLevelRead } = levels;
  const startRead = useCallback(() => startLevelRead(stepKey(templateId, item)), [startLevelRead, templateId, item]);
  const prescription = itemPrescription(item);
  const text = itemText(item);
  const note = (item.coach_note ?? '').trim() !== '' ? item.coach_note : null;
  const older = item.uses_older_drill_version ? olderVersionWords(item.drill_name ?? item.drill_id ?? name) : null;
  const doIt = older || text || chosenScale || note ? (
    <div className="t-body space-y-[var(--s2)]">
      {older && <p>{older}</p>}
      {text && <p>{prescription ? `${prescription}: ${text}` : text}</p>}
      {chosenScale && <p>Scale {chosenScale}</p>}
      {note && <p><span className="t-label">Note for coaches: </span>{note}</p>}
    </div>
  ) : null;
  const minutes = sheetMinutes(item);
  const sheet = sheetFields(item);
  // The source sheet's own fields, as written (lane YR): information only.
  const fixIt = minutes !== null || sheet.length > 0 ? (
    <div className="t-body space-y-[var(--s2)]">
      {minutes !== null && <p>{`Sheet says ${minutes} min (information; not timed or issued)`}</p>}
      {sheet.length > 0 && (
        // The same expander as before (lane YR), now inside level 3.
        <details>
          <summary className="t-label min-h-[var(--tap)] cursor-pointer py-[var(--s3)]">From the sheet</summary>
          <dl className="mt-[var(--s1)]">
            {sheet.map(([field, value]) => (
              <div key={field} className="mt-[var(--s1)]">
                <dt className="inline font-semibold">{`${field.replace(/_/g, ' ')}: `}</dt>
                <dd className="inline whitespace-pre-line">{sheetText(value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  ) : null;
  // A typed step with nothing for "Do it" offers no empty level.
  const offered = drillLevels(
    { purpose: '', cues: [], doIt, fullPage: null, chosenScale, fixIt },
    read, levelThree, 'coach', startRead, closedState.shape !== 'not_read',
  ).filter((level) => !(typed && level.level === 2 && doIt === null));
  return (
    <DrillLevels
      label={`Step ${item.ordinal}, ${name}`}
      name={name}
      stepNumber={item.ordinal}
      headingLevel="h5"
      amount={prescription || null}
      contact={contact}
      closed={closedState}
      gymRulesApply={gymRulesApplyTo(lines, closed?.top, shownContact)}
      levels={offered}
      depth={levels.depthOf(key)}
      onDepth={(depth) => levels.setDepth(key, depth)}
      read={read}
      onRead={startRead}
      needsRead={!typed && closedState.shape !== 'no_instruction'}
      audience="coach"
    />
  );
}

function CoachWorkoutTemplates() {
  // The new look (TemplatesRoom.module.css) is the same page in other clothes.
  const newLook = useRoomLook('coachPlans') === 'new';
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  // What the coach typed in "Find a template". It only narrows the list on
  // screen; the open template always stays (see `shown` below).
  const [query, setQuery] = useState('');
  // Bumped on every open, so focus moves to the opened template each time,
  // including a second open of the same one after an error.
  const [focusDetail, setFocusDetail] = useState(0);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  // Back to Edit when the form closes with no new version; centred, clear of the sticky bar.
  const [focusEdit, setFocusEdit] = useState(0);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusEdit === 0) return;
    editButtonRef.current?.focus({ preventScroll: true });
    editButtonRef.current?.scrollIntoView?.({ block: 'center' });
  }, [focusEdit]);

  const [openTemplateId, setOpenTemplateId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  // True while an issue is running. Opening a template unmounts the issue
  // control, and an issue whose control is gone answers to nobody: the cards
  // would exist with nothing on screen to say so.
  const [issuing, setIssuing] = useState(false);
  // The same, while a session script is being made from the open template.
  const [making, setMaking] = useState(false);
  // Edit (OD-2026-11-19-005; ED-UI PR2): the gate admits the roles the PATCH admits; the route decides.
  const [editingId, setEditingId] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editNotice, setEditNotice] = useState('');
  // A "Looks right" press that did not land: the server's words, or that its outcome is not known. Focused when set.
  const [looksRightError, setLooksRightError] = useState('');
  const looksRightAlertRef = useRef<HTMLDivElement | null>(null);
  // After a stale or unknown save, Cancel opens the template again from the server.
  const rereadOnCancel = useRef(false);
  // The request key of every issue that has no settled answer yet, by template
  // and athlete. Held here, above the issue control, which comes and goes.
  const requestKeys = useRef<RequestKeys>(new Map());
  // Counts detail reads, so only the LATEST one may change what is open. Two
  // reads can overlap (tap one template, then another, on slow wifi), and a
  // late answer to the first would otherwise swap the template under an open
  // issue control: the confirm sentence would name one template and send
  // another, or a result would sit under a template it was not issued from.
  const detailRead = useRef(0);
  // The athletes the issue control offers, read BESIDE the template rather
  // than after it arrives (lane TPLSPEED-1). null while a read runs, so an old
  // list never stands in for a read that is running or has failed (Overwatch
  // point 3). Counted like detailRead: only the latest read may set them.
  const [athletes, setAthletes] = useState<ReachableAthlete[] | null>(null);
  const [athletesFailed, setAthletesFailed] = useState(false);
  const athletesRead = useRef(0);
  // Each step's open level and drill (lane RH-1 PR b), held here by template and item, so a card stays open
  // across a re-open of the same template and an edit's Cancel. Not kept once the page is left.
  const readStepDrill = useCallback((key: string, signal: AbortSignal) => readReferenceInstruction(stepDrillOf(key), signal), []);
  const stepLevels = useDrillLevelState(readStepDrill, () => ({}));

  const loadAthletes = useCallback(async () => {
    athletesRead.current += 1;
    const thisRead = athletesRead.current;
    const latest = () => athletesRead.current === thisRead;
    setAthletes(null);
    setAthletesFailed(false);
    try {
      // The athletes this coach may act ON, not everyone in the gym: the
      // picker never offers an athlete the issue would then refuse.
      const response = await fetch(`${apiBase()}/api/pilot/coach/athletes`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('athletes read failed');
      const payload = (await response.json()) as { items?: unknown } | null;
      // A wrong-shaped answer is a failed read, not a gym with no athletes --
      // and so is a list with an entry this screen cannot read: dropping it
      // would quietly take an athlete out of the picker.
      if (!Array.isArray(payload?.items)) throw new Error('athletes read had no list');
      const readable = payload.items.filter(isReachableAthlete);
      if (readable.length !== payload.items.length) throw new Error('athletes read had an unreadable entry');
      if (latest()) {
        setAthletes(readable.sort((a, b) => a.full_name.localeCompare(b.full_name)));
        setAthletesFailed(false);
      }
    } catch {
      if (latest()) {
        setAthletes([]);
        setAthletesFailed(true);
      }
    }
  }, []);

  // No state is set before the first await, matching the session-scripts
  // page: a synchronous setState inside an effect cascades a render before
  // the request has even left.
  const load = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/workout-templates`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('The workout templates could not be loaded.');
      const payload = (await response.json()) as { templates?: Template[] };
      // Four old pages are left out of this list; one opened by its address still opens (hiddenWorkoutTemplates.ts).
      setTemplates((payload.templates ?? []).filter((template) => !HIDDEN_WORKOUT_TEMPLATE_IDS.has(template.template_id)));
      setLoadError('');
    } catch (error) {
      setTemplates([]);
      setLoadError(error instanceof Error ? error.message : 'The workout templates could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  const openTemplate = useCallback(async (templateId: string) => {
    detailRead.current += 1;
    const thisRead = detailRead.current;
    const latest = () => detailRead.current === thisRead;
    // Clearing the previous template's detail and error together, so one
    // template's items -- or its failure -- never render under another
    // template's name while the new read is in flight.
    setOpenTemplateId(templateId);
    setEditNotice('');
    setLooksRightError('');
    setEditingId('');
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setFocusDetail((count) => count + 1);
    // Started now, with the template's read, not after it (lane TPLSPEED-1);
    // every open starts it afresh, "Check again" included.
    void loadAthletes();
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/workout-templates?template_id=${encodeURIComponent(templateId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('That workout template could not be opened.');
      const payload = (await response.json()) as Partial<Omit<TemplateDetail, 'untestedDrills' | 'refusedDrills' | 'fieldDrafts'>> & {
        untested_drills?: unknown;
        refused_drills?: unknown;
        field_drafts?: unknown;
        closed_cards?: unknown;
      };
      if (!payload.template) throw new Error('That workout template could not be opened.');
      if (latest()) {
        setDetail({
          template: payload.template,
          items: payload.items ?? [],
          // Not sent: none to name, as before. Sent but not a list (null, or a
          // shape this screen cannot read): "not checked", never "none untested".
          untestedDrills: payload.untested_drills === undefined || Array.isArray(payload.untested_drills)
            ? namedDrills(payload.untested_drills)
            : null,
          // Not sent: undefined. Sent but not a list (null, or a shape this
          // screen cannot read): "could not be checked", never "none refused".
          refusedDrills: payload.refused_drills === undefined
            ? undefined
            : Array.isArray(payload.refused_drills) ? refusedDrillsFrom(payload.refused_drills) : null,
          fieldDrafts: typeof payload.field_drafts === 'object' && payload.field_drafts !== null
            ? (payload.field_drafts as TemplateFieldDrafts)
            : undefined,
          closedCards: closedCardsFrom(payload.closed_cards),
        });
      }
    } catch (error) {
      if (latest()) {
        setDetail(null);
        setDetailError(error instanceof Error ? error.message : 'That workout template could not be opened.');
      }
    } finally {
      if (latest()) setDetailLoading(false);
    }
  }, [loadAthletes]);

  // The current version of a template: the listed row of its lineage ("Reload it and edit the current version", the
  // route's 409). After a 409 or an unknown outcome the list was just read again, and a replaced version is not in it.
  const currentVersionId = (template: Template) =>
    templates.find((row) => row.lineage_id === template.lineage_id)?.template_id ?? template.template_id;

  // After a save the list is read again and the new version opens from the server.
  async function afterEditSaved(outcome: TemplateEditOutcome) {
    const reread = rereadOnCancel.current;
    rereadOnCancel.current = false;
    if (!outcome.changed) {
      setEditingId('');
      setEditBusy(false);
      // After a 409 or an unknown outcome nothing is known to be unwritten: no notice; the current version opens.
      if (reread && detail) {
        void openTemplate(currentVersionId(detail.template));
        return;
      }
      setEditNotice('Nothing changed. No new version was written.');
      setFocusEdit((count) => count + 1);
      return;
    }
    try { // The form stays, locked, until openTemplate closes it: the old version never shows meanwhile.
      await load();
      await openTemplate(outcome.templateId);
      setEditNotice(`Saved as version ${outcome.version}.`);
    } finally {
      setEditBusy(false);
    }
  }

  // "LOOKS RIGHT" (lane ED-UI PR4): as after a save, the new version opens from the server; a 409 or an
  // unknown outcome reads the list and this version again.
  async function pressLooksRight(field: TemplateMarkedField) {
    const opened = detail?.template;
    if (!opened || editBusy) return;
    setEditBusy(true);
    setEditNotice('');
    setLooksRightError('');
    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/workout-templates`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: opened.template_id, looks_right: field }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as { error?: string; changed?: boolean; template_id?: unknown; version?: unknown };
      if (!response.ok) throw new Error(payload.error || LOOKS_RIGHT_FAILED);
      if (payload.changed !== true || typeof payload.template_id !== 'string' || typeof payload.version !== 'number') {
        status = null; // A 2xx that does not say what it wrote: what happened is not known.
        throw new Error(LOOKS_RIGHT_UNKNOWN);
      }
      await load();
      await openTemplate(payload.template_id);
      setEditNotice(`Recorded as looks right. Saved as version ${payload.version}.`);
    } catch (failure) {
      const unknown = status === null || status >= 500;
      if (unknown || status === 409) {
        await load();
        await openTemplate(opened.template_id);
      }
      setLooksRightError(unknown ? LOOKS_RIGHT_UNKNOWN : (failure instanceof Error && failure.message) || LOOKS_RIGHT_FAILED);
    } finally {
      setEditBusy(false);
    }
  }

  // On the current version only, as Edit is (TEMPLATE_VERSION_STALE).
  const looksRightPress: LooksRightPress | undefined = detail && detail.template.superseded_at === null
    ? { onPress: (field) => void pressLooksRight(field), disabled: issuing || making || editBusy }
    : undefined;

  // After a 409 or an unknown outcome the list is read again; the form keeps what was typed.
  async function afterEditFailed(status: number | null) {
    try {
      if (status === null || status >= 500 || status === 409) {
        rereadOnCancel.current = true;
        await load();
      }
    } finally {
      setEditBusy(false);
    }
  }

  // A day on Class plans opens its template here: /coach/workout-templates?template=<id>.
  // Read once on arrival, from the address (client only); without the
  // parameter nothing changes. A template that cannot be opened says so in the
  // same place a failed open does.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('template');
    if (!requested) return;
    void (async () => {
      await openTemplate(requested);
    })();
  }, [openTemplate]);

  // The opened template is drawn right under its own card (below), and focus
  // goes to its heading, so the coach is taken to it rather than left at a
  // button that only changed its words while the template sat at the foot of
  // a long list (staging dry run, 2026-11-19). No smooth scroll: an instant
  // move needs no reduced-motion exception.
  useEffect(() => {
    if (focusDetail === 0) return;
    const heading = detailHeadingRef.current;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: 'start' });
  }, [focusDetail]);
  // After the heading's: a press's alert, when there is one, is where focus ends.
  useEffect(() => {
    if (!looksRightError) return;
    looksRightAlertRef.current?.focus({ preventScroll: true });
    looksRightAlertRef.current?.scrollIntoView?.({ block: 'center' });
  }, [looksRightError]);

  const openIsListed = openTemplateId !== null && templates.some((template) => template.template_id === openTemplateId);

  // Opened from the address (a Class plans day) before the list arrived, the
  // template was drawn first; when the list lands it moves under its own card,
  // which can be far down. If the coach is still on its heading (has not moved
  // on to anything else), bring it back into view. Focus is never taken from
  // a control the coach has moved to (review, 2026-11-19).
  useEffect(() => {
    if (!openIsListed) return;
    const heading = detailHeadingRef.current;
    if (heading && document.activeElement === heading) heading.scrollIntoView?.({ block: 'start' });
  }, [openIsListed]);

  // What the list shows: the templates that match the box, and always the open
  // one. Filtering never takes the open template off the screen, because an
  // issue or a plan being made from it answers to that block, and a result
  // with nowhere to show would be lost.
  const shown = templates.filter(
    (template) => template.template_id === openTemplateId || templateMatches(template, query),
  );
  const filtering = query.trim() !== '';
  const matchCount = templates.filter((template) => templateMatches(template, query)).length;
  const openHeldByFilter = filtering && openIsListed
    && !templates.some((template) => template.template_id === openTemplateId && templateMatches(template, query));

  const detailSection = openTemplateId === null ? null : (
          <section
            key="open-template"
            aria-labelledby="open-template-heading"
            className={newLook ? `mat-leather ${s.board}` : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] md:col-span-2'}
          >
            <div className="flex flex-wrap items-baseline">
              <h2
                id="open-template-heading"
                ref={detailHeadingRef}
                tabIndex={-1}
                className="t-command text-[length:var(--t-lg)]"
              >
                {detail ? detail.template.name : 'Workout template'}
              </h2>
              {detail && editingId !== detail.template.template_id && <FieldMark detail={detail} field="name" press={looksRightPress} />}
            </div>

            {detailLoading && (
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading the template...</p>
            )}

            {!detailLoading && detailError && (
              <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {detailError}
              </p>
            )}

            {/* On the kiosk floor, as the Issue control is (a utility cannot beat .t-body's size). */}
            {editNotice && <div data-surface="kiosk"><p role="status" className="t-body mt-[var(--s3)] text-[color:var(--bone-200)]">{editNotice}</p></div>}
            {looksRightError && (
              <div data-surface="kiosk">
                <div ref={looksRightAlertRef} tabIndex={-1} role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[color:var(--hide-900)] p-[var(--s4)]">
                  <p className="t-body font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> {looksRightError}</p>
                </div>
              </div>
            )}

            {!detailLoading && !detailError && detail && editingId === detail.template.template_id && (
              <div className="mt-[var(--s4)]">
                <TemplateEditForm
                  key={detail.template.template_id}
                  template={detail.template}
                  items={detail.items}
                  itemNames={detail.items.map((item, index) => `${index + 1}. ${itemName(item)}`)}
                  onCancel={() => {
                    setEditingId('');
                    if (rereadOnCancel.current) void openTemplate(currentVersionId(detail.template));
                    else setFocusEdit((count) => count + 1);
                    rereadOnCancel.current = false;
                  }}
                  onSaved={(outcome) => void afterEditSaved(outcome)}
                  onSaving={() => setEditBusy(true)}
                  onFailed={(status) => void afterEditFailed(status)}
                  busy={editBusy}
                />
              </div>
            )}

            {!detailLoading && !detailError && detail && editingId !== detail.template.template_id && (
              <>
                {/* Only the current version: the route refuses any other (TEMPLATE_VERSION_STALE). */}
                {detail.template.superseded_at === null && (
                  <div data-surface="kiosk" className="mt-[var(--s3)]">
                    <button ref={editButtonRef} type="button" disabled={issuing || making || editBusy}
                      onClick={() => { setEditNotice(''); setLooksRightError(''); setEditingId(detail.template.template_id); }}
                      className="btn btn--ghost" aria-label={`Edit: ${detail.template.name}`}>
                      Edit
                    </button>
                  </div>
                )}
                <TemplateFacts detail={detail} press={looksRightPress} />
                {(detail.template.coach_notes ?? '').trim() !== '' && (
                  <div className="mt-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
                    <p className="t-label">Coach notes<FieldMark detail={detail} field="coach_notes" press={looksRightPress} /></p>
                    <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{detail.template.coach_notes}</p>
                  </div>
                )}

                <div className="mt-[var(--s5)] flex flex-wrap items-baseline">
                  <h3 className="t-command text-[length:var(--t-md)]">The blocks</h3>
                  <FieldMark detail={detail} field="items" press={looksRightPress} />
                </div>

                {detail.items.length === 0 && (
                  <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                    This template has no items yet.
                  </p>
                )}

                {/* The gym's rules and the re-warm line, once, above every step (RH-1, as on the Floor). */}
                {detail.items.length > 0 && (
                  <div className="mt-[var(--s4)]"><WorkoutTopRules top={detail.closedCards ? detail.closedCards.top : null} /></div>
                )}

                {/* In the order the steps will be issued and planned (issueOrder; lane STEPWORDS-1,
                    3A-F6): a step an owner placed inside another sits straight after it. Each step starts
                    closed and opens in place (RH-1 PR b); the block is named where it changes. */}
                <ol className="mt-[var(--s4)] flex flex-col gap-[var(--s3)]">
                  {issueOrder(detail.items).map((item, index, ordered) => (
                    <li key={item.item_id} className="space-y-[var(--s3)]">
                      {(index === 0 || ordered[index - 1].block !== item.block) && (
                        <h4 className="t-label">{templateSectionWords(item.block)}</h4>
                      )}
                      <TemplateStepCard templateId={detail.template.template_id} item={item} closed={detail.closedCards} levels={stepLevels} />
                    </li>
                  ))}
                </ol>
              </>
            )}

            {/* Hidden, not unmounted, while editing: an issue or plan answer survives Cancel. */}
            {!detailLoading && !detailError && detail && (
              <div hidden={editingId === detail.template.template_id}>
                {/* Opening another template unmounts this whole block while
                    the new one loads (openTemplate clears `detail`), so the
                    control always starts clean: no athlete, no confirm step,
                    no result left over from the template open before. The
                    athletes are read by this component beside the template
                    and set back to loading by every open, so they start clean
                    too. The request keys are the one thing that must NOT
                    start clean, so they are this component's and are handed
                    down. */}
                {detail.items.length > 0 && (
                  <IssueToAthlete
                    template={detail.template}
                    untestedDrills={detail.untestedDrills}
                    refusedDrills={detail.refusedDrills}
                    athletes={athletes}
                    athletesFailed={athletesFailed}
                    onReloadAthletes={() => void loadAthletes()}
                    onRecheck={() => void openTemplate(detail.template.template_id)}
                    // Not while a session plan is being made: re-reading the
                    // template unmounts it and its answer (review B), the
                    // reason the Open template button waits too.
                    recheckBlocked={issuing || making}
                    onBusyChange={setIssuing}
                    requestKeys={requestKeys}
                  />
                )}

                {/* Keyed by the template, and unmounted with the block above
                    when another template is opened: a result never sits under
                    a template it was not made from. */}
                {detail.items.length > 0 && (
                  <MakeSessionScript
                    key={detail.template.template_id}
                    templateId={detail.template.template_id}
                    onBusyChange={setMaking}
                  />
                )}
              </div>
            )}
          </section>
  );

  return (
    <main
      className={newLook
        ? 'room room--floor min-h-screen px-[var(--s4)] py-[var(--s6)]'
        : 'room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]'}
    >
      <div className={newLook ? s.room : 'mx-auto max-w-5xl'} onKeyUp={newLook ? clearOfTheBars : undefined}>
        <header className={newLook ? s.top : 'border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]'}>
          {newLook ? null : <p className="t-eyebrow">Coach Workspace</p>}
          <h1 className={newLook ? undefined : 't-command mt-[var(--s3)] text-[length:var(--t-2xl)]'}>Workout Templates</h1>
          <ClusterNav cluster="planning" />
          <p className={newLook ? 't-body' : 't-body mt-[var(--s3)] max-w-3xl text-[color:var(--bone-300)]'}>
            The reusable session shapes behind the plans: what a session of each type looks like,
            block by block. Open one to issue it to an athlete, or to make a session plan from
            it. Delivering a session live happens from Session Plans.
          </p>
          <div className={newLook ? s.links : 'mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]'}>
            <Link href="/coach/session-scripts" className="btn btn--ghost">
              Go to Session Plans
            </Link>
            <Link href="/coach/drills" className="btn btn--ghost">
              Back to drill library
            </Link>
          </div>
        </header>

        <section className={newLook ? s.pile : 'mt-[var(--s6)]'}>
          <h2 className={newLook ? undefined : 't-command text-[length:var(--t-lg)]'}>Templates</h2>

          {loading && <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading...</p>}

          {!loading && loadError && (
            <div className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{loadError}</p>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                This is a failure to load, not an empty catalog of templates.
              </p>
            </div>
          )}

          {!loading && !loadError && templates.length === 0 && (
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              No workout templates are loaded in this environment yet.
            </p>
          )}

          {!loading && !loadError && templates.length > 0 && (
            <div className="mt-[var(--s4)] flex max-w-xl flex-col gap-[var(--s2)]">
              <label className="t-label" htmlFor="template-find">Find a template</label>
              <input
                id="template-find"
                type="search"
                className="input input--kiosk"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name, what it is for, session type, age group or level"
                autoComplete="off"
              />
              <p aria-live="polite" className="t-label text-[color:var(--bone-400)]">
                {filtering
                  ? `${matchCount} of ${templates.length} ${templates.length === 1 ? 'template matches' : 'templates match'}.${openHeldByFilter ? ' The open template stays in the list.' : ''}`
                  : `${templates.length} ${templates.length === 1 ? 'template' : 'templates'}.`}
              </p>
              {filtering && shown.length === 0 && (
                <p className="t-body text-[color:var(--bone-300)]">
                  {`No template matches "${query.trim()}". Clear the box to see them all.`}
                </p>
              )}
            </div>
          )}

          {/* One grid holds the cards AND the open template, so the template is
              drawn right under its own card instead of below the whole list,
              and moving it (another card opened, the box narrowed, the list
              arriving after an address opened it) never remounts it: an issue
              or a plan being made from it keeps its answer. That holds only
              because the block and the cards are ONE keyed array: React matches
              keys within an array, so a block that moved from its own slot
              into the array would be rebuilt and lose its answer (review,
              2026-11-19). A template the list does not hold (an address naming
              one this read did not return, or the list not loaded yet) is drawn
              first. */}
          <div className={newLook ? s.pads : 'mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2'}>
            {[
              ...(openIsListed || detailSection === null ? [] : [detailSection]),
              ...shown.flatMap((template) => {
              const card = (
                <article
                  key={template.template_id}
                  className={newLook ? s.pad : 'mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]'}
                  data-paper={newLook || undefined}
                >
                  <div className="flex items-baseline justify-between gap-[var(--s3)]">
                    <h3 className="t-command text-[length:var(--t-md)]">{template.name}</h3>
                    <span className="plaque" style={{ fontSize: 'var(--t-md)' }}>{template.difficulty ?? `difficulty ${NOT_SET}`}</span>
                  </div>
                  <p className="t-label mt-[var(--s2)]">{templateFacts(template)}</p>
                  <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">{orNotWritten(template.intent)}</p>
                  {template.requires_coach_authorization && (
                    <p className="t-body mt-[var(--s2)] text-[length:var(--t-md)] text-[color:var(--bone-300)]">
                      Requires coach authorization before use.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void openTemplate(template.template_id)}
                    className="btn btn--ghost mt-[var(--s4)]"
                    // Not while an issue runs (its answer would be lost), and not
                    // for the template already showing with its issue control (a
                    // stray tap would wipe the result the coach is reading). A
                    // template with no steps has no control, and can be re-read.
                    disabled={issuing || making || editingId !== '' || editBusy || (openTemplateId === template.template_id && detail !== null && detail.items.length > 0)}
                  >
                    {openTemplateId === template.template_id ? 'Showing template' : 'Open template'}
                  </button>
                </article>
              );
              return template.template_id === openTemplateId && detailSection ? [card, detailSection] : [card];
            }),
            ]}
          </div>
        </section>

      {/* The four words, at the foot of the page — the same foot the
          approved boards put under every full screen. See WorkAxis. */}
      <WorkAxis />
      </div>
    </main>
  );
}

export default function CoachWorkoutTemplatesPage() {
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachWorkoutTemplates />
    </RoleSessionGate>
  );
}
