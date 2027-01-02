'use client';

// "Readings around each piece of work" on a gap's card (docs/current/SHADOW_IMPROVE_DESIGN.md 4.1, 4.2, 4.5 and 7.2;
// slice 8). Staff only. For each piece of work on the gap's target: the readings before and after it with their dates,
// its sessions, costs and setting, and the holds and restrictions that overlapped it. It shows no change, average, rate
// or order, and never says that work helped. Kept apart from "Readings before and after" (GapResults.tsx): the two
// read different windows, and each says its own.
//
// Correctness is the server's (work-readings/route.ts). It is read only when the coach opens it.

import { useEffect, useId, useRef, useState } from 'react';

import { ask } from '@/components/GapStartDay';
import { settingLabel } from '@/components/InterventionStartFields';
import { formatGymDay } from '@/src/lib/gymTime';
import type { EpisodeReason } from '@/src/server/pilot/improvementEpisodes';
import type { NotCountedReason, PieceOfWork } from '@/src/server/pilot/improvementWorkReadings';

const ROUTE = '/api/pilot/progression/work-readings';
const TITLE = 'Readings around each piece of work';
const WINDOW = 'Before: the last 5 readings before the work’s first session. After: the first 5 after its last session. The “Readings before and after” card, where a gap has one, counts from the start day instead.';
// Why the same session can read differently on the two cards, once and with no number beside it (8282555892).
const COUNTS = 'This card counts a coach’s report only where two coaches have marked the same chances often enough, so a session can read differently here than on the “Readings before and after” card.';
// The field says no check is in force, not why: a bar that cannot be read gives it too (Codex 5118053203).
const NO_CHECK = ' This gym has no check of the coaches in force, so no report counts.';
/** OVERWATCH 8285340808: practice only is not said while a report this card does not count leaves it in doubt. */
const NOT_COUNTED_DIFFER = 'A coach’s report this card does not count shows, or may show, the wanted way in another setting.';
const LEFT_OUT = 'A reading marked “left out” is on or before the latest day this work was chosen, asked for, accepted or recorded, so it is not used.';
// The route answers not_measured only where no target was chosen: a draft's target is a behaviour or energy
// (improvement_drafts), and a rule gap that energy raised is read as energy. No screen has "Show options" yet (8289503595).
const NOT_MEASURED = ['Not measured by the app.', 'No target has been chosen for this gap.'];
const READ_FAILED = 'The readings around each piece of work could not be read. Close and open to try again.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again, then reload.';
const NOT_FOUND = 'This gap could not be found for this athlete, or your access to their work has ended. Reload to check.';

type Target = { kind: 'behaviour'; behaviour_key: string } | { kind: 'energy' };
type TargetAnswer = { target: Target } & (
  | { state: 'read'; check_in_force: boolean; pieces: PieceOfWork[]; removed_by_rule_4: number }
  | { state: 'unreadable'; check_in_force: boolean; reasons: string[] }
  | { state: 'work_not_identified' });
/** The route's answer (improvementWorkReadingsLoader.ts), declared here: no screen imports the loader. */
type Answer = { state: 'not_measured' } | { state: 'read'; targets: TargetAnswer[] };

/** Why a piece of work cannot be used, in plain words. A new reason does not compile until it is worded here. */
const UNUSABLE: Readonly<Record<EpisodeReason, string>> = {
  OPTION_NOT_RECORDED: 'Which option it was, or the day it was recorded, is not stored.',
  NOT_DELIVERED: 'It is not recorded as delivered.',
  NO_SESSION_DAYS: 'Its session days are not stored.',
  NO_START_DAY: 'No day shows when it was chosen or recorded, so the readings before it cannot be placed.',
  TOO_FEW_BEFORE: 'Fewer than 5 readings before it that are not left out.',
  TOO_FEW_AFTER: 'Fewer than 5 readings after it so far.',
  TRIGGER_IN_AFTER: 'A reading after it is on a day that raised the gap.',
  DAY_SPLIT: 'One day’s readings would be cut in two at the far edge of the readings before or after.',
  SESSION_ON_TWO_DAYS: 'A session near it has reports on more than one day.',
  OTHER_WORK_NOT_PLACED: 'Other work on this target cannot be placed in time against it.',
  OTHER_WORK_IN_SPAN: 'Other work on this target falls within its readings.',
  CONFOUNDED: 'A coach’s review called it confounded.',
  OBSERVER_UNRECORDED: 'A reading does not name its coach.',
  OBSERVERS_DIFFER: 'Different coaches observed before and after.',
  TIMING_UNDEFINED: 'A reading’s time of day is not known.',
  TIMING_DIFFERS: 'The readings before and after were taken at different times of day.',
  READING_SHARED: 'A reading is also used by other work.',
};
/** Why a session with reports gives no reading. */
const NO_READING: Readonly<Record<NotCountedReason, string>> = {
  NO_CHECK_IN_FORCE: 'the gym has no check of the coaches in force',
  NO_SESSION_BEFORE_WORK: 'there is no session before the work with a usable coach’s report on this behaviour, so its coaches cannot be checked',
  BEFORE_CHECK_WINDOW: 'it is from before the 84 days the check of the coaches reaches back',
  COACHES_NOT_CHECKED: 'its coaches have not passed the check of two coaches marking the same chances, or a report does not name its coach',
  ATTEMPT_HELD: 'a coach whose reports do not count also marked a chance in it',
  ALL_DISPUTED: 'the coaches disagree on every chance',
  ON_TWO_DAYS: 'its reports are on more than one day',
  CAPTURE_FAILED: 'its reports were all saved as failed captures',
};
/** A hold by what it stops, never by a reason. `conditioning_only` pauses conditioning (trainingHolds.ts). */
const HOLD_KINDS: Readonly<Record<string, string>> = { all_training: 'no training', contact_only: 'no contact', conditioning_only: 'no conditioning' };

const day = (value: string) => formatGymDay(value) ?? value;
const days = (values: readonly string[]) => values.map(day).join(', ');
const until = (from: string, to: string | null) => (to === null ? `from ${day(from)}, not ended` : `${day(from)} to ${day(to)}`);
type Reading = PieceOfWork['after'][number] & { left_out_by_rule_2?: boolean | null };
const reading = (each: Reading) => `${day(each.day)}: shown on ${each.shown} of ${each.chances} chances${each.left_out_by_rule_2 ? ' (left out)' : each.left_out_by_rule_2 === null ? ' (cannot be placed)' : ''}`;
const cost = (each: { known: boolean; value?: number }) => (each.known ? String(each.value) : 'not known');
const listed = (name: string, lines: readonly string[]) => `${name}: ${lines.length > 0 ? lines.join('; ') : 'none'}.`;

/** One piece of work in plain words: a title and its lines, in the order they are shown. */
export function pieceWords(piece: PieceOfWork): { title: string; lines: string[] } {
  const { option, costs, setting } = piece;
  const title = option
    ? `${option.name ?? 'An option no longer in the library'}, version ${option.version}${option.demand_level ? `, level ${option.demand_level}` : ''}`
    : 'Option not recorded';
  const without = piece.sessions_without_reading.map((session) => `${days(session.days)}, ${session.phase} the work: no reading, because ${session.reasons.map((reason) => NO_READING[reason]).join('; and because ')}`);
  // One phrase for both directions: the answer carries no direction, and 7.2 lists none for this route (8282555892).
  const sightings = setting?.standing === 'shown_elsewhere' ? setting.sightings.map((each) => `in ${settingLabel(each.setting)}, on ${day(each.day)}`) : [];
  return {
    title,
    lines: [
      // With no option recorded, how it was picked is not known either (8289503595): the title says "Option not recorded".
      ...(piece.option === null ? [] : [piece.chosen_through_options ? 'Chosen through “Show options”.' : 'Picked by hand.']),
      piece.session_days.length > 0 ? `Sessions: ${days(piece.session_days)}.` : 'No session days stored.',
      piece.usable ? 'Usable.' : `Not usable. ${piece.reasons.map((reason) => UNUSABLE[reason]).join(' ')}`,
      listed('Before', piece.before.map(reading)),
      listed('After', piece.after.map(reading)),
      ...(without.length > 0 ? [listed('Sessions with reports but no reading', without)] : []),
      `Sessions counted: ${cost(costs.sessions)}. Minutes recorded: ${cost(costs.minutes)}${costs.minutes.planned === null ? '' : ` (planned ${costs.minutes.planned}, not used)`}.`,
      setting === null ? 'Setting: not known.'
        : setting.standing === 'practice_only' ? 'Setting: in practice only. Not shown the wanted way in another setting on the 2nd to the 6th day after the last session.'
          : setting.standing === 'shown_elsewhere' ? `Setting: shown the wanted way ${sightings.join('; ')}.`
            : setting.reasons.includes('NOT_COUNTED_DIFFER') ? `Setting: not known. ${NOT_COUNTED_DIFFER}` : 'Setting: not known.',
      ...(piece.holds.length > 0 ? [listed('Training holds', piece.holds.map((hold) => `${HOLD_KINDS[hold.kind!]}, ${until(hold.from_day, hold.to_day)}`))] : []),
      ...(piece.restrictions.length > 0 ? [listed('Restrictions in force', piece.restrictions.map((each) => until(each.from_day, each.to_day)))] : []),
    ],
  };
}

/** What load the piece's days carried: under its own heading, never beside the drill's costs (4.2). */
export function loadWords({ costs }: PieceOfWork): string {
  const { load } = costs;
  const over = load.fromDay && load.toDay ? `, over ${day(load.fromDay)} to ${day(load.toDay)}` : '';
  return `Session effort × minutes: ${cost(load)}${load.known ? over : ''}. Unvalidated in boxing.`;
}

const targetName = (target: Target) => (target.kind === 'energy' ? 'Energy' : `Behaviour ${target.behaviour_key}`);

const isDay = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isCount = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
// A known cost is above zero: missing or zero reads "not known" (4.2), and the server never sends it as known.
const isCost = (value: { known?: unknown; value?: unknown }) => value?.known === false || (value?.known === true && Number.isFinite(value.value) && (value.value as number) > 0);
const isSpan = (span: { from_day?: unknown; to_day?: unknown }) => isDay(span?.from_day) && (span.to_day === null || isDay(span.to_day));
const isReading = (each: Reading) => isDay(each?.day) && isCount(each.shown) && isCount(each.chances) && each.shown! <= each.chances!;
/** Every field the card draws, of the shape it draws: anything else is an answer it does not know. */
function isPiece(piece: PieceOfWork): boolean {
  const { costs, setting, option } = piece;
  return typeof piece.execution_id === 'string' && typeof piece.usable === 'boolean' && typeof piece.chosen_through_options === 'boolean'
    && (option === null || (isCount(option.version) && [null, 'A', 'B', 'C'].includes(option.demand_level)
      && (option.name === null || typeof option.name === 'string')))
    && piece.reasons.every((reason) => Object.hasOwn(UNUSABLE, reason)) && piece.usable === (piece.reasons.length === 0)
    && piece.session_days.every(isDay) && piece.before.every(isReading) && piece.after.every(isReading)
    && piece.before.every((each) => [true, false, null].includes(each.left_out_by_rule_2))
    && piece.sessions_without_reading.every((session) => session.days.length > 0 && session.days.every(isDay)
      && ['before', 'during', 'after'].includes(session.phase) && session.reasons.length > 0
      && session.reasons.every((reason) => Object.hasOwn(NO_READING, reason)))
    && isCost(costs.sessions) && isCost(costs.minutes) && (costs.minutes.planned === null || Number.isFinite(costs.minutes.planned))
    && isCost(costs.load) && (costs.load.fromDay === null || isDay(costs.load.fromDay)) && (costs.load.toDay === null || isDay(costs.load.toDay))
    && (setting === null || setting.standing === 'practice_only'
      || (setting.standing === 'not_known' && Array.isArray(setting.reasons) && setting.reasons.every((reason) => typeof reason === 'string'))
      || (setting.standing === 'shown_elsewhere' && setting.sightings.length > 0
        && setting.sightings.every((each) => isDay(each.day) && typeof each.setting === 'string')))
    && piece.holds.every((hold) => Object.hasOwn(HOLD_KINDS, hold.kind ?? '') && isSpan(hold)) && piece.restrictions.every(isSpan);
}
function isTarget(each: TargetAnswer): boolean {
  const { target } = each;
  const named = target?.kind === 'energy' || (target?.kind === 'behaviour' && typeof target.behaviour_key === 'string' && target.behaviour_key !== '');
  return named && (each.state === 'work_not_identified'
    || (each.state === 'unreadable' && typeof each.check_in_force === 'boolean' && Array.isArray(each.reasons))
    || (each.state === 'read' && typeof each.check_in_force === 'boolean' && isCount(each.removed_by_rule_4) && each.pieces.every(isPiece)));
}

/** The answer, or null for one this screen does not know: it is then never drawn as readings. */
export function answerOf(body: Record<string, unknown>): Answer | null {
  if (body.state === 'not_measured') return { state: 'not_measured' };
  // The route answers not_measured for a gap with no target, so an empty list is not an answer it gives.
  if (body.state !== 'read' || !Array.isArray(body.targets) || body.targets.length === 0) return null;
  const targets = body.targets as TargetAnswer[];
  try {
    return targets.every(isTarget) ? { state: 'read', targets } : null;
  } catch {
    // A list or object missing: never drawn as readings.
    return null;
  }
}

type Read = { phase: 'idle' | 'reading' } | { phase: 'done'; answer: Answer } | { phase: 'refused' | 'failed'; line: string };

export function GapWorkReadings({ athleteId, gapId, gapName }: Readonly<{ athleteId: string; gapId: string; gapName: string }>) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ phase: 'idle' });
  const detailId = useId();
  const inFlight = useRef<AbortController | null>(null);
  // A read still open when the card goes is dropped; the page gives each athlete and gap a card of its own. RoleSessionGate
  // hides the page with an Activity, which keeps this state: a read it stopped is then a failed read, asked again on the next
  // open, not "Reading..." for good (8289503595).
  useEffect(() => () => {
    inFlight.current?.abort();
    setRead((now) => (now.phase === 'reading' ? { phase: 'failed', line: READ_FAILED } : now));
  }, []);

  async function readOnce() {
    const controller = new AbortController();
    inFlight.current = controller;
    setRead({ phase: 'reading' });
    const query = new URLSearchParams({ athlete_id: athleteId, gap_id: gapId });
    const answer = await ask(`${ROUTE}?${query}`, undefined, controller.signal);
    if (controller.signal.aborted) return;
    if (answer?.status === 401) setRead({ phase: 'refused', line: SIGN_IN_ENDED });
    else if (answer?.status === 403 || answer?.status === 404) setRead({ phase: 'refused', line: NOT_FOUND });
    else {
      const known = answer?.status === 200 ? answerOf(answer.body) : null;
      setRead(known ? { phase: 'done', answer: known } : { phase: 'failed', line: READ_FAILED });
    }
  }

  // Read again on each open, so work recorded since is not missed; a refusal stands until the page is reloaded.
  function toggle() {
    setOpen(!open);
    if (!open && read.phase !== 'reading' && read.phase !== 'refused') void readOnce();
  }

  if (athleteId === '') return null;
  const action = `${open ? 'Hide' : 'Show'} the readings around each piece of work`;
  const targets = read.phase === 'done' && read.answer.state === 'read' ? read.answer.targets : [];
  // The route says it on each target, whatever the sessions say (OVERWATCH 8284867659 point 4).
  const uncheckedGym = targets.some((each) => (each.state === 'read' || each.state === 'unreadable') && !each.check_in_force);
  const line = (text: string, index = 0) => <p key={index} className="t-body text-[color:var(--bone-200)]">{text}</p>;
  return (
    <div data-surface="kiosk" data-testid={`gap-work-readings-${gapId}`}>
      <h3 className="t-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]">{TITLE}</h3>
      {line(WINDOW)}
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" aria-expanded={open} aria-controls={open ? detailId : undefined}
        aria-label={`${action}: ${gapName}`} onClick={toggle}>
        {action}
      </button>
      {/* On the card from the start, so a screen reader is already listening when a line is written into it. A refusal
          stays whether the card is open or not: closing it does not dismiss it (AGENT_KERNEL.md, the floor). */}
      <p role="status" className="t-body text-[color:var(--bone-200)]">
        {read.phase === 'refused' ? read.line : open ? (read.phase === 'reading' ? 'Reading...' : read.phase === 'failed' ? read.line : '') : ''}
      </p>
      {open ? (
        <div id={detailId} className="mt-[var(--s3)] space-y-[var(--s2)]">
          {read.phase !== 'done' ? null : read.answer.state === 'not_measured' ? NOT_MEASURED.map(line) : [COUNTS + (uncheckedGym ? NO_CHECK : ''), LEFT_OUT].map(line)}
          {targets.map((each) => (
            <div key={targetName(each.target)} className="space-y-[var(--s2)]">
              <h4 className="t-body font-semibold text-[color:var(--bone-100)]">{targetName(each.target)}</h4>
              {each.state === 'work_not_identified' ? line('Which work was done for it cannot be identified, so nothing is listed.')
                : each.state === 'unreadable' ? line('Its readings could not be read cleanly, so nothing is listed.')
                  : (
                    <>
                      {each.pieces.length === 0 ? line('No recorded work on it.') : null}
                      {each.removed_by_rule_4 > 0 ? line(`Not usable because other work on it overlapped or could not be placed, or a coach’s review called it confounded: ${each.removed_by_rule_4}.`) : null}
                      {each.pieces.map((piece) => {
                        const words = pieceWords(piece);
                        return (
                          <div key={piece.execution_id} className="space-y-[var(--s1)]">
                            <h5 className="t-body font-semibold text-[color:var(--bone-100)]">{words.title}</h5>
                            {words.lines.map(line)}
                            <h6 className="t-body font-semibold text-[color:var(--bone-100)]">Everything the athlete did</h6>
                            {line(loadWords(piece))}
                          </div>
                        );
                      })}
                    </>
                  )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
