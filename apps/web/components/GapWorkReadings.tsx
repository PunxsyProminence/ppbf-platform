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
const WINDOW = 'Before: the last 5 readings before the work’s first session. After: the first 5 after its last session. “Readings before and after” counts from the start day instead.';
// Why the same session can read differently on the two cards, once and with no number beside it (8282555892).
const COUNTS = 'This card counts a coach’s report only where two coaches have marked the same chances often enough, so a session can read differently here than in “Readings before and after”.';
const NO_CHECK = ' This gym has not switched that check on yet, so no report counts.';
const LEFT_OUT = 'A reading marked “left out” is on or before the latest day this work was chosen, asked for, accepted or recorded, so it is not used.';
const READ_FAILED = 'The readings around each piece of work could not be read. Close and open to try again.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again, then reload.';
const NOT_FOUND = 'This gap could not be found for this athlete, or your access to their work has ended. Reload to check.';

type Target = { kind: 'behaviour'; behaviour_key: string } | { kind: 'energy' };
type TargetAnswer = { target: Target } & (
  | { state: 'read'; pieces: PieceOfWork[]; removed_by_rule_4: number }
  | { state: 'unreadable'; reasons: string[] }
  | { state: 'work_not_identified' });
/** The route's answer (improvementWorkReadingsLoader.ts), declared here: no screen imports the loader. */
type Answer = { state: 'not_measured' } | { state: 'read'; targets: TargetAnswer[] };

/** Why a piece of work cannot be used, in plain words. A new reason does not compile until it is worded here. */
const UNUSABLE: Readonly<Record<EpisodeReason, string>> = {
  OPTION_NOT_RECORDED: 'Which option it was, or the day it was recorded, is not stored.',
  NOT_DELIVERED: 'It is not recorded as delivered.',
  NO_SESSION_DAYS: 'Its session days are not stored.',
  NO_START_DAY: 'No day shows when it was chosen or recorded, so the readings before it cannot be placed.',
  TOO_FEW_BEFORE: 'Fewer than 5 readings before it.',
  TOO_FEW_AFTER: 'Fewer than 5 readings after it so far.',
  TRIGGER_IN_AFTER: 'A reading after it is on a day that raised the gap.',
  DAY_SPLIT: 'One day’s readings would be split between before and after.',
  SESSION_ON_TWO_DAYS: 'A session near it has reports on two days.',
  OTHER_WORK_NOT_PLACED: 'Other work on this target has no session days, so it cannot be placed.',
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
  NO_CHECK_IN_FORCE: 'the gym’s check of the coaches is not switched on',
  NO_SESSION_BEFORE_WORK: 'no coached session before the work, so its coaches cannot be checked',
  BEFORE_CHECK_WINDOW: 'from before the 84 days the check of the coaches reaches back',
  COACHES_NOT_CHECKED: 'its coaches have not marked the same chances often enough',
  ATTEMPT_HELD: 'a coach whose reports do not count marked a chance differently',
  ALL_DISPUTED: 'the coaches disagree on every chance',
  ON_TWO_DAYS: 'its reports are on two days',
};
const HOLD_KINDS: Readonly<Record<string, string>> = { all_training: 'all training', contact_only: 'no contact', conditioning_only: 'conditioning only' };

const day = (value: string) => formatGymDay(value) ?? value;
const days = (values: readonly string[]) => values.map(day).join(', ');
const until = (from: string, to: string | null) => (to === null ? `from ${day(from)}, not ended` : `${day(from)} to ${day(to)}`);
type Reading = PieceOfWork['after'][number] & { left_out_by_rule_2?: boolean | null };
const reading = (each: Reading) => `${day(each.day)}: shown on ${each.shown} of ${each.chances} chances${each.left_out_by_rule_2 ? ' (left out)' : ''}`;
const cost = (each: { known: boolean; value?: number }) => (each.known ? String(each.value) : 'not known');
const listed = (name: string, lines: readonly string[]) => `${name}: ${lines.length > 0 ? lines.join('; ') : 'none'}.`;

/** One piece of work in plain words: a title and its lines, in the order they are shown. */
export function pieceWords(piece: PieceOfWork): { title: string; lines: string[] } {
  const { option, costs, setting } = piece;
  const title = option
    ? `${option.name ?? 'An option no longer in the library'}, version ${option.version}${option.demand_level ? `, level ${option.demand_level}` : ''}`
    : 'Option not recorded';
  const without = piece.sessions_without_reading.map((session) => `${days(session.days)}, ${session.phase} the work: no reading, because ${session.reasons.map((reason) => NO_READING[reason]).join(' and ')}`);
  // One phrase for both directions: the answer carries no direction, and 7.2 lists none for this route (8282555892).
  const sightings = setting?.standing === 'shown_elsewhere' ? setting.sightings.map((each) => `in ${settingLabel(each.setting)}, on ${day(each.day)}`) : [];
  return {
    title,
    lines: [
      piece.chosen_through_options ? 'Chosen through “Show options”.' : 'Picked by hand.',
      piece.session_days.length > 0 ? `Sessions: ${days(piece.session_days)}.` : 'No session days stored.',
      piece.usable ? 'Usable.' : `Not usable. ${piece.reasons.map((reason) => UNUSABLE[reason]).join(' ')}`,
      listed('Before', piece.before.map(reading)),
      listed('After', piece.after.map(reading)),
      ...(without.length > 0 ? [listed('Sessions with reports but no reading', without)] : []),
      `Sessions counted: ${cost(costs.sessions)}. Minutes recorded: ${cost(costs.minutes)}${costs.minutes.planned === null ? '' : ` (planned ${costs.minutes.planned}, not used)`}.`,
      setting === null ? 'Setting: not known.'
        : setting.standing === 'practice_only' ? 'Setting: in practice only. Not shown the wanted way in another setting on the 2nd to the 6th day after the last session.'
          : setting.standing === 'shown_elsewhere' ? `Setting: shown the wanted way ${sightings.join('; ')}.` : 'Setting: not known.',
      ...(piece.holds.length > 0 ? [listed('Training holds', piece.holds.map((hold) => `${HOLD_KINDS[hold.kind ?? ''] ?? 'a hold'}, ${until(hold.from_day, hold.to_day)}`))] : []),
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

/** The answer, or null for one this screen does not know: it is then never drawn as readings. */
export function answerOf(body: Record<string, unknown>): Answer | null {
  if (body.state === 'not_measured') return { state: 'not_measured' };
  if (body.state !== 'read' || !Array.isArray(body.targets)) return null;
  const targets = body.targets as TargetAnswer[];
  try {
    const known = targets.every((each) => (each.state === 'read' && each.pieces.every((piece) => {
      pieceWords(piece);
      loadWords(piece);
      return piece.reasons.every((reason) => Object.hasOwn(UNUSABLE, reason))
        && piece.sessions_without_reading.every((session) => session.reasons.every((reason) => Object.hasOwn(NO_READING, reason)));
    })) || each.state === 'unreadable' || each.state === 'work_not_identified');
    return known ? { state: 'read', targets } : null;
  } catch {
    // A field missing or of another shape: never drawn as readings.
    return null;
  }
}

type Read = { phase: 'idle' | 'reading' } | { phase: 'done'; answer: Answer } | { phase: 'refused' | 'failed'; line: string };

export function GapWorkReadings({ athleteId, gapId, gapName }: Readonly<{ athleteId: string; gapId: string; gapName: string }>) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ phase: 'idle' });
  const detailId = useId();
  const inFlight = useRef<AbortController | null>(null);
  // A read still open when the card goes is dropped; the page gives each athlete and gap a card of its own.
  useEffect(() => () => inFlight.current?.abort(), []);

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

  function toggle() {
    setOpen(!open);
    if (!open && (read.phase === 'idle' || read.phase === 'failed')) void readOnce();
  }

  if (athleteId === '') return null;
  const action = `${open ? 'Hide' : 'Show'} the readings around each piece of work`;
  const targets = read.phase === 'done' && read.answer.state === 'read' ? read.answer.targets : [];
  const uncheckedGym = targets.some((each) => each.state === 'read'
    && each.pieces.some((piece) => piece.sessions_without_reading.some((session) => session.reasons.includes('NO_CHECK_IN_FORCE'))));
  const line = (text: string, index = 0) => <p key={index} className="t-body text-[color:var(--bone-200)]">{text}</p>;
  return (
    <div data-surface="kiosk" data-testid={`gap-work-readings-${gapId}`}>
      <h3 className="t-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]">{TITLE}</h3>
      {line(WINDOW)}
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" aria-expanded={open} aria-controls={open ? detailId : undefined}
        aria-label={`${action}: ${gapName}`} onClick={toggle}>
        {action}
      </button>
      {/* On the card from the start, so a screen reader is already listening when a line is written into it. */}
      <p role="status" className="t-body text-[color:var(--bone-200)]">
        {open ? (read.phase === 'reading' ? 'Reading...' : read.phase === 'refused' || read.phase === 'failed' ? read.line : '') : ''}
      </p>
      {open && read.phase === 'done' ? (
        <div id={detailId} className="mt-[var(--s3)] space-y-[var(--s2)]">
          {read.answer.state === 'not_measured' ? line('Not measured by the app.') : [COUNTS + (uncheckedGym ? NO_CHECK : ''), LEFT_OUT].map(line)}
          {targets.map((each) => (
            <div key={targetName(each.target)} className="space-y-[var(--s2)]">
              <h4 className="t-body font-semibold text-[color:var(--bone-100)]">{targetName(each.target)}</h4>
              {each.state === 'work_not_identified' ? line('Which work was done for it cannot be identified, so nothing is listed.')
                : each.state === 'unreadable' ? line('Its readings could not be read cleanly, so nothing is listed.')
                  : (
                    <>
                      {each.pieces.length === 0 ? line('No recorded work on it.') : null}
                      {each.removed_by_rule_4 > 0 ? line(`Not usable because other work on it overlapped, or a coach’s review called it confounded: ${each.removed_by_rule_4}.`) : null}
                      {each.pieces.map((piece) => {
                        const words = pieceWords(piece);
                        return (
                          <div key={piece.execution_id} className="space-y-[var(--s1)]">
                            <h5 className="t-body font-semibold text-[color:var(--bone-100)]">{words.title}</h5>
                            {words.lines.map(line)}
                            <p className="t-body font-semibold text-[color:var(--bone-100)]">Everything the athlete did</p>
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
