'use client';

// A workout step that starts closed and opens in place, level by level (lane
// RH-1; the owner's request of 2026-12-14, five fixed levels replacing the three
// of OD-2026-09-19-001, whose other rules hold: safety text is never hidden, and
// reading never logs, completes or moves progression).
//
//   1 Name              step, name, time or reps, contact, sign-off, the drill's
//                       own stop rules. Always in view.
//   2 Do it             enough to train from.
//   3 Fix it, scale it  errors, corrections, what to avoid, other scale levels.
//   4, 5                not built: nothing about them is drawn.
//
// The levels are a list (DrillLevel[]), so 4 and 5 are two more entries later.
// Every section is DrillDetail's own part and words (DrillDetail.tsx exports),
// never a second copy. An empty section is left off the card; the full drill
// page keeps its "Not written yet" lines.
//
// Nothing here fetches. The caller owns the read and its state, so a card keeps
// its open level and its drill across a re-read of the list.

import { type ReactNode, useEffect, useId } from 'react';

import { executionSteps, humanizeContactLevel, isNotWritten, listItems, setupAndEquipment } from '@/src/lib/drillPresentation';
import { levelTwoScale, otherScaleLevels } from '@/src/lib/drillLevels';
import type { ClosedCardLines, ClosedCards, GymRuleLine } from '@/src/server/pilot/drillClosedCard';

import {
  DRILL_WORDS,
  DrillCues,
  DrillHowItRuns,
  DrillListSection,
  DrillScaleLevel,
  DrillTextSection,
  StopRuleList,
} from './DrillDetail';
import type { DrillDetailView, DrillStopRuleView } from './drillDetailView';

/** The words of the athlete Progress page, where the same read is made. */
export const LOADING_THE_DRILL = 'Loading the drill…';
export const DRILL_DID_NOT_LOAD = 'The drill did not load. Nothing about your assignment changed — try again in a minute.';
/** Overwatch Q2 on #2798: no reason is given. */
export const NO_LIBRARY_INSTRUCTIONS = 'There are no library instructions for this drill. Ask your coach how to run it.';
/** Overwatch Q3 on #2798: an unread sign-off must not look like "not required". */
export const CLOSED_LINES_NOT_READ = 'The stop rules for this drill, and whether it needs coach authorization, could not be read. Ask your coach how to run it.';
export const TOP_NOT_READ = 'The stop rules for every drill could not be read.';
/** Overwatch change 1 on #2798: never deny the gym's rules standing above the card. */
export const NONE_OF_ITS_OWN = 'No stop rules of its own. The ones at the top apply to it.';
export const AUTHORIZATION_REQUIRED = 'Coach authorization required';

/** What the closed card knows before anything is opened. */
export type ClosedState =
  | { shape: 'lines'; lines: ClosedCardLines }
  /** A drill with nothing in the library to open: no reason is given. */
  | { shape: 'no_instruction' }
  /** A step with no drill: its text is its name. */
  | { shape: 'free_text' }
  /** The lines could not be read. */
  | { shape: 'not_read' };

export type DrillRead =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; view: DrillDetailView | null };

export interface DrillLevel {
  level: number;
  /** The control's words, and its label with the step after a colon. */
  control: string;
  available: boolean;
  content: ReactNode;
}

export interface DrillLevelsProps {
  /** "Step 3, Jab Ladder", for the controls' labels. */
  label: string;
  name: string;
  stepNumber: number | null;
  headingLevel: 'h4' | 'h6';
  /** Time or reps, as the coach set them; null draws nothing. */
  amount: string | null;
  /** The contact line(s) of the closed card. */
  contact: ReactNode;
  closed: ClosedState;
  /** The gym's rules apply to this drill (a NONE_OF_ITS_OWN card), or there are none (DrillDetail's sentence). */
  gymRulesApply: boolean;
  levels: DrillLevel[];
  /** 0 closed; otherwise the deepest level open. */
  depth: number;
  onDepth: (depth: number) => void;
  /** Asked when a level that needs the drill is first open and nothing is read yet. */
  read: DrillRead;
  onRead: () => void;
  needsRead: boolean;
}

const BODY = 't-body break-words [overflow-wrap:anywhere]';

export default function DrillLevels(props: DrillLevelsProps) {
  const { label, name, stepNumber, headingLevel: Heading, amount, contact, closed, gymRulesApply, levels, depth, onDepth, read, onRead, needsRead } = props;
  const contentId = useId();

  // Read once, on the first opening, and again only on "Try again".
  useEffect(() => {
    if (depth >= 2 && needsRead && read.status === 'idle') onRead();
  }, [depth, needsRead, read.status, onRead]);

  const offered = levels.filter((level) => level.available);
  return (
    <div className="mat-leather--raised min-w-0 rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s3)]">
      <div className="min-w-0">
        {stepNumber !== null && <p className="t-label">Step {stepNumber}</p>}
        <Heading className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{name}</Heading>
      </div>
      <div className={`${BODY} space-y-[var(--s2)]`}>
        {amount && <p>{amount}</p>}
        {contact}
        <ClosedSafety closed={closed} gymRulesApply={gymRulesApply} />
      </div>
      {offered.length > 0 && (
        <div className="flex flex-wrap gap-[var(--s3)]">
          {offered.map((level) => {
            // Open while the card is open at least this deep; closing a level closes the ones inside it.
            const open = depth >= level.level;
            return (
              <button
                key={level.level}
                type="button"
                aria-expanded={open}
                aria-controls={open ? `${contentId}-${level.level}` : undefined}
                aria-label={`${level.control}: ${label}`}
                onClick={() => onDepth(open ? level.level - 1 : level.level)}
                className="btn btn--kiosk btn--ghost"
              >
                {level.control}
              </button>
            );
          })}
        </div>
      )}
      {offered.filter((level) => depth >= level.level).map((level) => (
        <div key={level.level} id={`${contentId}-${level.level}`} className="space-y-[var(--s3)] break-words [overflow-wrap:anywhere]">
          {level.content}
        </div>
      ))}
    </div>
  );
}

function ClosedSafety({ closed, gymRulesApply }: { closed: ClosedState; gymRulesApply: boolean }) {
  if (closed.shape === 'free_text') return null;
  if (closed.shape === 'no_instruction') return <p>{NO_LIBRARY_INSTRUCTIONS}</p>;
  if (closed.shape === 'not_read') return <p>{CLOSED_LINES_NOT_READ}</p>;
  const { lines } = closed;
  return (
    <>
      {lines.requires_coach_authorization && <p className="font-semibold">{AUTHORIZATION_REQUIRED}</p>}
      {lines.stop_rules.length > 0 ? (
        <StopRuleList heading={DRILL_WORDS.stopRules} rules={ruleViews(lines.stop_rules, 'drill')} />
      ) : (
        <p>{gymRulesApply ? NONE_OF_ITS_OWN : DRILL_WORDS.noStopRules}</p>
      )}
    </>
  );
}

function ruleViews(texts: readonly string[], origin: DrillStopRuleView['origin']): DrillStopRuleView[] {
  return texts.map((text, index) => ({ ordinal: index + 1, text, origin, kind: '' }));
}

/** The gym's rules and the re-warm line, once, above every card (Overwatch Q1; no step numbers beside them). */
export function WorkoutTopRules({ top }: { top: ClosedCards['top'] | null }) {
  if (top === null) return <p className="t-body">{TOP_NOT_READ}</p>;
  if (top.every_drill.length === 0 && top.before_contact.length === 0) return null;
  // A gym rule narrowed to some contact levels says which.
  const said = (rule: GymRuleLine) => (rule.contact_levels
    ? `${rule.text} Only for: ${rule.contact_levels.map(humanizeContactLevel).join(', ')}.`
    : rule.text);
  const everyDrill = top.every_drill.map(said);
  const beforeContact = top.before_contact.map(said);
  return (
    <section aria-label="Safety" className="mat-leather--raised rounded-[var(--r-lg)] border-2 border-[color:var(--brass-700)] p-[var(--s4)] space-y-[var(--s3)]">
      {everyDrill.length > 0 && <StopRuleList heading={DRILL_WORDS.everyDrill} rules={ruleViews(everyDrill, 'universal')} />}
      {beforeContact.length > 0 && <StopRuleList heading={DRILL_WORDS.beforeContact} rules={ruleViews(beforeContact, 'universal')} />}
    </section>
  );
}

/** What the caller knows without reading the drill: today's card shows it, so it never waits on a read. */
export interface RowFacts {
  purpose: string;
  cues: string[];
  /** Dose, status and the log action, drawn at once (Overwatch change 3). */
  doIt: ReactNode;
  /** The link to the full drill page; null when there is none. */
  fullPage: ReactNode;
  chosenScale: string | null;
}

/**
 * Levels 2 and 3 of a drill. Level 2: what it is for, set-up, how it runs, how
 * much, cues, what good looks like, "If it breaks", "Move on when", the readiness
 * lines of this drill, the chosen (or starting) scale level, and the log action.
 * Level 3: common errors, corrections, what to avoid, every other scale level.
 */
export function drillLevels(
  row: RowFacts,
  read: DrillRead,
  levelThree: boolean,
  audience: 'athlete' | 'coach',
  onRetry: () => void,
  /** False when the closed card's lines could not be read: level 2 then says what the drill read has of them. */
  closedLinesRead = true,
): DrillLevel[] {
  const view = read.status === 'ready' ? read.view : null;
  const purpose = row.purpose.trim() !== '' ? row.purpose : view?.purpose ?? '';
  const cues = row.cues.length > 0 ? row.cues : view?.cues ?? [];
  const { setup, equipment } = view ? setupAndEquipment(view.setup, view.equipment, view.id, view.coach?.lineageId) : { setup: null, equipment: null };
  const steps = view ? executionSteps(view.execution) : [];
  const shownScale = view ? levelTwoScale(view.scaleLevels, row.chosenScale) : null;
  const scale = view?.scaleLevels.find((level) => level.level === shownScale) ?? null;
  const readiness = view?.stopRules.filter((rule) => rule.kind === 'warmup_decay') ?? [];
  const written = (text: string | undefined) => (text && !isNotWritten(text) ? listItems(text) : null);

  const status = read.status === 'loading'
    ? <p className="working">{LOADING_THE_DRILL}</p>
    : read.status === 'failed'
      ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body">{DRILL_DID_NOT_LOAD}</p>
          <button type="button" className="btn btn--kiosk btn--ghost" onClick={onRetry}>Try again</button>
        </div>
      )
      // It answered, with nothing to open: said, never shown as a drill with nothing written.
      : read.status === 'ready' && view === null
        ? <p className="t-body">{NO_LIBRARY_INSTRUCTIONS}</p>
        : null;
  // The closed card could not say these; the drill read can.
  const ownRules = view?.stopRules.filter((rule) => rule.origin === 'drill' && rule.kind !== 'warmup_decay') ?? [];
  const gymRules = view?.stopRules.filter((rule) => rule.origin === 'universal' && rule.kind !== 'warmup_decay') ?? [];
  const recovered = !closedLinesRead && view ? (
    <>
      {view.requiresCoachAuthorization && <p className="t-body font-semibold">{AUTHORIZATION_REQUIRED}</p>}
      {ownRules.length > 0 && <StopRuleList heading={DRILL_WORDS.stopRules} rules={ownRules} />}
      {gymRules.length > 0 && <StopRuleList heading={DRILL_WORDS.everyDrill} rules={gymRules} />}
    </>
  ) : null;

  const others = view ? otherScaleLevels(view.scaleLevels, row.chosenScale) : [];
  const errors = written(view?.commonErrors);
  const corrections = written(view?.corrections);
  const bad = written(view?.bad);
  const two = (
    <>
      {purpose.trim() !== '' && <DrillTextSection heading={DRILL_WORDS.purpose} text={purpose} />}
      {status}
      {recovered}
      {setup && <DrillTextSection heading={DRILL_WORDS.setup} text={setup} />}
      {equipment && <DrillTextSection heading={DRILL_WORDS.equipment} text={equipment} />}
      {steps.length > 0 && view && <DrillHowItRuns id={view.id} steps={steps} />}
      {row.doIt}
      {cues.length > 0 && <DrillCues id={`${view?.id ?? 'row'}-cues`} cues={cues} />}
      {written(view?.good) && <DrillListSection id={`${view?.id}-good`} heading={DRILL_WORDS.good} items={written(view?.good) ?? []} />}
      {written(view?.correctionPath) && <DrillListSection id={`${view?.id}-path`} heading={DRILL_WORDS.ifItBreaks} items={written(view?.correctionPath) ?? []} />}
      {written(view?.exitCondition) && <DrillListSection id={`${view?.id}-exit`} heading={DRILL_WORDS.exit} items={written(view?.exitCondition) ?? []} />}
      {readiness.length > 0 && <StopRuleList heading={DRILL_WORDS.beforeContact} rules={readiness} />}
      {scale && view && (
        <DrillScaleLevel level={scale} open chosen={scale.level === row.chosenScale} drillContactLevel={view.contactLevel} audience={audience} />
      )}
      {!levelThree && row.fullPage}
    </>
  );
  const three = (
    <>
      {errors && <DrillListSection id={`${view?.id}-errors`} heading={DRILL_WORDS.commonErrors} items={errors} />}
      {corrections && <DrillListSection id={`${view?.id}-corrections`} heading={DRILL_WORDS.corrections} items={corrections} />}
      {bad && <DrillListSection id={`${view?.id}-bad`} heading={DRILL_WORDS.bad} items={bad} />}
      {view && others.map((level) => (
        <DrillScaleLevel key={level.level} level={level} open={false} chosen={false} drillContactLevel={view.contactLevel} audience={audience} />
      ))}
      {row.fullPage}
    </>
  );
  return [
    { level: 2, control: 'Do it', available: true, content: two },
    { level: 3, control: 'Fix it, scale it', available: levelThree, content: three },
  ];
}
