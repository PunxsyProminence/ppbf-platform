'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateShort } from '@/src/lib/gymTime';
import type { AdultCardPart, AdultEarnedItems } from '@/src/server/pilot/adultEarnedItems';
import type { EarnedItemKind, LockerFinish } from '@/src/server/pilot/earnedChoices';
import { milestoneByKey, recognitionPhrase } from '@/src/shared/achievementPaths';
import {
  RecognitionReadError,
  addOlder,
  joinFreshPage,
  readRecognitionPage,
  type RecognitionCursor,
} from './recognitionPages';

/**
 * ONE ATHLETE'S EARNED PAGE, AS A CARD (lane FLOORCARD, FC-1b; plan
 * docs/current/FLOORCARD_PLAN.md section 2). Read-only. It draws what
 * GET /api/pilot/earned/athlete sends and nothing else.
 *
 * ONLY WHAT IS EARNED (Jason 2026-12-04, option B). No unearned slot, no
 * "next", no count to beat, no total across kinds: a kind with nothing in it
 * is left out, not drawn empty. Newest first within each kind, as the server
 * sends it.
 *
 * WORDS. Every phrase that already exists is reused, never re-written:
 * milestone and session words from achievementPaths.ts (the athlete's `label`,
 * a family's `family`), a coach's recognition from recognitionPhrase, and how
 * a 1% Club membership started from the 1% Club screen (see SOURCE_WORDS).
 * The lines this card adds itself are marked PROPOSED.
 *
 * `audience` IS FRAMING, NEVER A DIFFERENT SET OF FACTS, as on
 * AthleteAchievements: 'family' says the same items in the words a parent came
 * to hear. "Why it matters" on a goal is drawn when the server sent it, and the
 * server sends it only to the athlete and the coach (OD-2026-10-12-011).
 *
 * FLOOR MINIMUMS. No text under --t-md (19.1px); every control is a 55px tap.
 *
 * THE LOCKER'S CHOICES (FC-2c; plan section 7; App Overwatch comments
 * 7896013464 and 7896095822 on PR 2408). Every reader sees each item out or in
 * the bag, the finish and the pin, the same way. Only the athlete's own page
 * passes `choices`, which draws the controls; the coach's and guardian's pages
 * pass none. The finishes are drawn by name, in name order, never in the order
 * they unlock: they look equal.
 */

/** The page's name and path segment, held here once. Jason named it "Locker" (App Overwatch on PR 2415, 2026-12-04). */
export const EARNED_PAGE_NAME = 'Locker';
export const EARNED_PAGE_SLUG = 'locker';

/**
 * An adult's own page (FC-3b), and its path segment. Jason named it "What You
 * Have Earned" (App Overwatch on PR 2428, 2026-12-04). A name and path of its
 * own: a coach and a parent also have a door called EARNED_PAGE_NAME, at
 * EARNED_PAGE_SLUG, for an athlete's page (FC-1c).
 */
export const ADULT_EARNED_PAGE_NAME = 'What You Have Earned';
export const ADULT_EARNED_PAGE_SLUG = 'earned';

export type EarnedAudience = 'athlete' | 'family';

/** Out on the Locker, or in the bag (FC-2b). No stored choice is out (call (b)). */
interface Chosen {
  out?: boolean;
}

export interface EarnedItemsPayload {
  /** The athlete these were read for; the route always sends it. Without it, "Show older" is not offered. */
  athlete_id?: string;
  session_seals: ReadonlyArray<{ sessions: number; earned_on: string } & Chosen>;
  milestones: ReadonlyArray<Chosen & {
    milestone_key: string;
    awarded_by_role: string;
    coach_display_name: string | null;
    note: string;
    awarded_at: string;
  }>;
  recognitions: ReadonlyArray<Chosen & {
    recognition_id: string;
    coach_display_name: string;
    kind: string;
    note: string;
    created_at: string;
  }>;
  recognitions_capped: boolean;
  /** Where "Show older" starts (the recognition route's `before_` pair); null when nothing is older. */
  recognitions_next?: RecognitionCursor | null;
  goals_reached: ReadonlyArray<{ goal_id: string; title: string; reached_at: string; why_it_matters?: string } & Chosen>;
  one_percent_club: ReadonlyArray<Chosen & {
    nomination_id: string;
    source: string;
    milestone_key: string | null;
    decided_at: string | null;
  }>;
  /** FC-2b: the finish shown, the unlocked finishes only, whether the chosen one waits for its award, the pin. */
  finish?: LockerFinish;
  finishes_unlocked?: ReadonlyArray<LockerFinish>;
  finish_waiting?: boolean;
  pinned_goal?: PinnableGoal | null;
}

/** One of the athlete's own-words goals, as the pin carries it: its words and whether it is reached. */
export interface PinnableGoal {
  goal_id: string;
  title: string;
  reached: boolean;
}

/** What the athlete's own page hands the card to draw its controls (FC-2c). */
export interface LockerChoiceControls {
  /** The athlete's own-words goals, reached or not; null while they are not read. */
  readonly pinnable: ReadonlyArray<PinnableGoal> | null;
  readonly onItem: (kind: EarnedItemKind, key: string, out: boolean) => void;
  readonly onFinish: (finish: LockerFinish) => void;
  readonly onPin: (goalId: string | null) => void;
}

/** The finishes by name. PROPOSED wording. */
export const FINISH_NAMES: Readonly<Record<LockerFinish, string>> = { plank: 'Plank', canvas: 'Canvas', hide: 'Hide', brass: 'Brass' };

/** One item's choice, by its kind and its own key (FC-2b's), in a new payload. */
export function withItemOut(earned: EarnedItemsPayload, kind: EarnedItemKind, key: string, out: boolean): EarnedItemsPayload {
  const set = <T extends Chosen>(items: ReadonlyArray<T>, keyOf: (item: T) => string) =>
    items.map((item) => (keyOf(item) === key ? { ...item, out } : item));
  switch (kind) {
    case 'session_seal': return { ...earned, session_seals: set(earned.session_seals, (seal) => String(seal.sessions)) };
    case 'milestone': return { ...earned, milestones: set(earned.milestones, (milestone) => milestone.milestone_key) };
    case 'recognition': return { ...earned, recognitions: set(earned.recognitions, (recognition) => recognition.recognition_id) };
    case 'goal': return { ...earned, goals_reached: set(earned.goals_reached, (goal) => goal.goal_id) };
    default: return { ...earned, one_percent_club: set(earned.one_percent_club, (membership) => membership.nomination_id) };
  }
}

/** How a membership started, in the 1% Club screen's own words (app/coach/one-percent-club/page.tsx SOURCE_LABEL). */
export const SOURCE_WORDS: Readonly<Record<string, string>> = {
  coach_nomination: 'Nominated by a coach',
  milestone_surfaced: 'Surfaced by a milestone',
  self_peer_nomination: 'Self / peer nomination',
};

const SECTION = 'space-y-[var(--s3)]';
const HEADING = 't-command text-[length:var(--t-lg)]';
const ITEM =
  'rounded-[var(--r-md)] border-2 border-[color:var(--brass-600)] bg-[rgba(0,0,0,.3)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-100)]';
const DETAIL = 'mt-[var(--s1)] block text-[length:var(--t-md)] text-[color:var(--bone-300)]';
const CONTROL =
  'mt-[var(--s2)] flex min-h-[var(--tap)] cursor-pointer items-center gap-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-100)]';
const TICK = 'h-[28px] w-[28px] shrink-0 accent-[color:var(--brass-600)]';

/**
 * An item with its choice. `out` undefined means the item takes no choice (an
 * older recognition read by "Show older": the read gives choices to the newest
 * page only), so it says neither.
 */
function ChosenItem({ out, onFlip, recognitionId, children }: {
  readonly out: boolean | undefined;
  readonly onFlip?: (out: boolean) => void;
  readonly recognitionId?: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <li className={ITEM} data-recognition-id={recognitionId} tabIndex={recognitionId ? -1 : undefined}>
      <span id={`${id}-what`}>{children}</span>
      {out === undefined ? null : <span className={DETAIL}>{out ? 'Out' : 'In the bag'}</span>}
      {out !== undefined && onFlip ? (
        <label className={CONTROL}>
          <input
            type="checkbox"
            role="switch"
            className={TICK}
            checked={out}
            aria-labelledby={`${id}-what ${id}-switch`}
            onChange={() => onFlip(!out)}
          />
          <span id={`${id}-switch`}>Out on your Locker</span>
        </label>
      ) : null}
    </li>
  );
}

/** The finish and the pin, for every reader; with `choices`, the athlete's pickers. Words PROPOSED. */
function LockerPart({ earned, isFamily, choices }: {
  readonly earned: EarnedItemsPayload;
  readonly isFamily: boolean;
  readonly choices?: LockerChoiceControls;
}) {
  const id = useId();
  const finish = earned.finish ?? 'plank';
  const pin = earned.pinned_goal ?? null;
  const pinnable = choices?.pinnable ?? null;
  const pinOptions = pinnable && pin && !pinnable.some((goal) => goal.goal_id === pin.goal_id) ? [...pinnable, pin] : pinnable ?? [];
  const byName = [...(earned.finishes_unlocked ?? ['plank'])].sort((a, b) => FINISH_NAMES[a].localeCompare(FINISH_NAMES[b]));
  return (
    <section className={SECTION} aria-labelledby={`${id}-locker`}>
      <h2 id={`${id}-locker`} className={HEADING}>{isFamily ? 'Their Locker' : 'Your Locker'}</h2>
      <p className={DETAIL}>{`Locker finish: ${FINISH_NAMES[finish]}`}</p>
      {pin ? <p className={DETAIL}>{`${pin.reached ? 'Pinned goal' : 'Working toward'}: ${pin.title}`}</p> : null}
      {choices ? (
        <>
          <p className={DETAIL}>
            These change only how your Locker looks. Everything you earned stays here, and anyone who can open your
            Locker sees it the same way.
          </p>
          <fieldset role="radiogroup" aria-labelledby={`${id}-finish`} aria-describedby={earned.finish_waiting ? `${id}-waiting` : undefined}>
            <legend id={`${id}-finish`} className={HEADING}>Locker finish</legend>
            {byName.map((option) => (
              <label key={option} className={CONTROL}>
                <input
                  type="radio"
                  className={TICK}
                  name={`${id}-finish-choice`}
                  value={option}
                  checked={finish === option}
                  onChange={() => choices.onFinish(option)}
                  // The finish shown while the chosen one waits can still be chosen, which ends the wait.
                  onClick={() => {
                    if (finish === option && earned.finish_waiting) choices.onFinish(option);
                  }}
                />
                {FINISH_NAMES[option]}
              </label>
            ))}
            {earned.finish_waiting ? <p id={`${id}-waiting`} className={DETAIL}>Comes back if the award it needs is restored.</p> : null}
          </fieldset>
          {pinnable === null ? null : pinOptions.length === 0 ? (
            <p className={DETAIL}>No goal in your own words to pin yet.</p>
          ) : (
            <div>
              <label htmlFor={`${id}-pin`} className={HEADING}>Pinned goal</label>
              <select
                id={`${id}-pin`}
                className="mt-[var(--s2)] block min-h-[var(--tap)] w-full rounded-[var(--r-md)] bg-[rgba(0,0,0,.3)] px-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-100)]"
                value={pin?.goal_id ?? ''}
                aria-describedby={`${id}-pin-seen`}
                onChange={(event) => choices.onPin(event.target.value || null)}
              >
                <option value="">No pinned goal</option>
                {pinOptions.map((goal) => <option key={goal.goal_id} value={goal.goal_id}>{goal.title}</option>)}
              </select>
              {/* App Overwatch's words (PR 2943, comment 7897710523): who can see the pinned words. */}
              <p id={`${id}-pin-seen`} className={DETAIL}>Your coaches and a linked parent can see a pinned goal.</p>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

/** The rows and position of a page of recognitions, without the choices on them. */
function wallKey(earned: EarnedItemsPayload): string {
  return JSON.stringify([earned.athlete_id, earned.recognitions.map((row) => row.recognition_id), earned.recognitions_next ?? null]);
}

/** An instant (a mark, a recognition) as the gym's calendar day. */
function instantDay(value: string | null): string {
  return value ? formatGymDateShort(value) ?? '' : '';
}

function joined(...parts: Array<string | null | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.trim())).join(' · ');
}

/** The catalogue's consistency milestone for a seal: "Walked in" at 1, "5 sessions logged" at 5. */
function sealWords(sessions: number, audience: EarnedAudience): string {
  const milestone = milestoneByKey(sessions === 1 ? 'consistency.first_session' : `consistency.${sessions}`);
  if (!milestone) return `${sessions} sessions logged`;
  return audience === 'family' ? milestone.family : milestone.label;
}

/**
 * The milestones this card lists: the catalogue's own, less the session-count
 * ones. The Sessions list already carries those from the session rows, so a
 * stored row for one (written by hand, since nothing in the app awards one)
 * would only say the same thing twice, or claim sessions that never happened.
 * A key the catalogue does not know is left out, as the panel leaves it out
 * (earnedMilestoneKeys).
 */
function listedMilestones(milestones: EarnedItemsPayload['milestones']): EarnedItemsPayload['milestones'] {
  return milestones.filter((milestone) => {
    const known = milestoneByKey(milestone.milestone_key);
    return known !== null && known.evidence !== 'session_count';
  });
}

function milestoneWords(key: string, audience: EarnedAudience): string {
  const milestone = milestoneByKey(key);
  if (!milestone) return key;
  return audience === 'family' ? milestone.family : milestone.label;
}

/** Who marked it: a coach by name, the athlete as "you", a parent as the parent. Never an account. PROPOSED wording. */
function markedBy(role: string, coachName: string | null, audience: EarnedAudience): string {
  if (role === 'coach') return coachName ? `Marked by ${coachName}` : 'Marked by a coach';
  if (role === 'self') return audience === 'family' ? 'They marked it themselves' : 'You marked it';
  if (role === 'parent') return audience === 'family' ? 'Marked by a parent or guardian' : 'Marked by your parent or guardian';
  return '';
}

export default function EarnedItemsCard({
  earned,
  audience,
  onRefused,
  choices,
}: {
  readonly earned: EarnedItemsPayload;
  readonly audience: EarnedAudience;
  /** The athlete's own page only: draws the Locker's controls (FC-2c). */
  readonly choices?: LockerChoiceControls;
  /**
   * Called when "Show older" is refused (401, 403, 404: signed out, no longer allowed, gone). The
   * page around the card decides what a refusal does to the card (a guardian whose link was
   * removed meanwhile must not keep the child's card), as it does for its own refused read.
   */
  readonly onRefused?: () => void;
}) {
  const isFamily = audience === 'family';
  const milestones = listedMilestones(earned.milestones);

  // CAPS-2 (23F-F8): "Show older" for the coach wall. `extended` is every row shown once an older
  // page has been read; a fresh `earned` is joined to it by id (see joinFreshPage).
  const [extended, setExtended] = useState<{
    athleteId: string;
    items: EarnedItemsPayload['recognitions'][number][];
    next: RecognitionCursor | null;
  } | null>(null);
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [olderShown, setOlderShown] = useState(false);
  const latestEarned = useRef(earned);
  const wallRef = useRef<HTMLUListElement | null>(null);
  const focusRow = useRef<string | null>(null);
  useEffect(() => {
    latestEarned.current = earned;
  }, [earned]);
  useEffect(() => {
    if (!focusRow.current) return;
    const id = focusRow.current;
    focusRow.current = null;
    const row = Array.from(wallRef.current?.children ?? []).find((el) => el.getAttribute('data-recognition-id') === id);
    (row as HTMLElement | undefined)?.focus();
  }, [extended]);

  const firstNext = earned.recognitions_next ?? null;
  const joinedWall = extended && extended.athleteId === earned.athlete_id
    ? joinFreshPage(extended.items, extended.next, earned.recognitions, firstNext)
    : null;
  const view = joinedWall ?? { items: [...earned.recognitions], next: firstNext };
  // A fresh page that shares no row started the list again: the older rows are gone from it.
  const restarted = joinedWall?.restarted ?? false;
  // Without the athlete (the route always sends it) there is nothing to read older rows for.
  const wallNext = earned.athlete_id ? view.next : null;

  async function showOlder() {
    if (!wallNext || olderState === 'loading') return;
    const readFor = earned;
    const athleteId = readFor.athlete_id;
    if (!athleteId) return;
    setOlderState('loading');
    setOlderShown(false);
    try {
      const page = await readRecognitionPage<EarnedItemsPayload['recognitions'][number]>(athleteId, {
        limit: 100,
        before: wallNext,
      });
      // A fresh read of the page landed meanwhile with other rows: this answer was not asked of that list.
      // A choice made meanwhile changes no row or position, so it keeps the answer.
      if (wallKey(latestEarned.current) !== wallKey(readFor)) {
        setOlderState('idle');
        return;
      }
      const items = addOlder(view.items, page.items);
      focusRow.current = items.length > view.items.length ? items[view.items.length].recognition_id : null;
      setExtended({ athleteId, items, next: page.next });
      setOlderState('idle');
      setOlderShown(true);
    } catch (error) {
      // A refusal (signed out, not allowed, gone) is told to the page, which drops the card as for
      // its own refused read; anything else (a 400 is our own position, a 5xx or a dropped line is
      // not known) keeps the rows and offers the read again.
      if (error instanceof RecognitionReadError && error.refused) {
        setExtended(null);
        setOlderState('failed');
        onRefused?.();
        return;
      }
      setOlderState('failed');
    }
  }
  const nothingYet =
    earned.session_seals.length === 0
    && milestones.length === 0
    && earned.recognitions.length === 0
    && earned.goals_reached.length === 0
    && earned.one_percent_club.length === 0;

  // Only the newest page of recognitions takes a choice, and always as `earned` has it now (the rows
  // "Show older" keeps are older copies); an older row read by "Show older" says neither.
  const outById = new Map(earned.recognitions.map((recognition) => [recognition.recognition_id, recognition.out ?? true]));
  const flip = (kind: EarnedItemKind, key: string) => (choices ? (out: boolean) => choices.onItem(kind, key, out) : undefined);

  if (nothingYet) {
    const line = (
      <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
        {/* PROPOSED wording. */}
        {isFamily ? 'Nothing here yet.' : 'Nothing here yet. What you earn in this gym shows up here.'}
      </p>
    );
    return (
      <div className="space-y-[var(--s5)]">
        <LockerPart earned={earned} isFamily={isFamily} choices={choices} />
        {line}
      </div>
    );
  }

  return (
    <div className="space-y-[var(--s5)]">
      <LockerPart earned={earned} isFamily={isFamily} choices={choices} />
      {view.items.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-recognitions">
          {/* What a coach said comes first: the one thing here a person said to them (AthleteAchievements). */}
          {/* The panel's own heading and signature (AthleteAchievements.tsx). */}
          <h2 id="earned-recognitions" className={HEADING}>
            {isFamily ? 'What the coaches have said' : 'What your coaches have said'}
          </h2>
          <ul ref={wallRef} className="space-y-[var(--s2)]" role="list">
            {view.items.map((recognition) => {
              const phrase = recognitionPhrase(recognition.kind);
              return (
                <ChosenItem
                  key={recognition.recognition_id}
                  recognitionId={recognition.recognition_id}
                  out={outById.get(recognition.recognition_id)}
                  onFlip={flip('recognition', recognition.recognition_id)}
                >
                  {isFamily ? phrase?.family ?? recognition.kind : phrase?.said ?? recognition.kind}
                  {recognition.note ? <span className={DETAIL}>“{recognition.note}”</span> : null}
                  <span className={DETAIL}>
                    — {recognition.coach_display_name}, {instantDay(recognition.created_at)}
                  </span>
                </ChosenItem>
              );
            })}
          </ul>
          {wallNext && (
            <>
              <p className={DETAIL}>
                {/* PROPOSED wording. */}
                The newest are shown here. Older ones are still kept.
              </p>
              {olderState === 'failed' && <p className={DETAIL}>Older ones could not be read just now.</p>}
              <button
                type="button"
                className="btn btn--ghost min-h-[var(--tap)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60"
                disabled={olderState === 'loading'}
                onClick={() => void showOlder()}
              >
                {olderState === 'loading' ? 'Reading older ones…' : olderState === 'failed' ? 'Try again' : 'Show older'}
              </button>
            </>
          )}
          {olderShown && !restarted ? <p role="status" className={DETAIL}>Older ones are shown.</p> : null}
        </section>
      )}

      {earned.one_percent_club.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-one-percent">
          <h2 id="earned-one-percent" className={HEADING}>1% Club</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.one_percent_club.map((membership) => (
              <ChosenItem key={membership.nomination_id} out={membership.out ?? true} onFlip={flip('one_percent_club', membership.nomination_id)}>
                1% Club
                <span className={DETAIL}>
                  {joined(
                    SOURCE_WORDS[membership.source],
                    membership.milestone_key ? milestoneWords(membership.milestone_key, audience) : null,
                    instantDay(membership.decided_at),
                  )}
                </span>
              </ChosenItem>
            ))}
          </ul>
        </section>
      )}

      {earned.goals_reached.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-goals">
          <h2 id="earned-goals" className={HEADING}>Goals reached</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.goals_reached.map((goal) => (
              <ChosenItem key={goal.goal_id} out={goal.out ?? true} onFlip={flip('goal', goal.goal_id)}>
                {goal.title}
                {goal.why_it_matters ? <span className={DETAIL}>{goal.why_it_matters}</span> : null}
                <span className={DETAIL}>{instantDay(goal.reached_at)}</span>
              </ChosenItem>
            ))}
          </ul>
        </section>
      )}

      {milestones.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-milestones">
          <h2 id="earned-milestones" className={HEADING}>Milestones</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {milestones.map((milestone) => (
              <ChosenItem key={milestone.milestone_key} out={milestone.out ?? true} onFlip={flip('milestone', milestone.milestone_key)}>
                {milestoneWords(milestone.milestone_key, audience)}
                {milestone.note ? <span className={DETAIL}>“{milestone.note}”</span> : null}
                <span className={DETAIL}>
                  {joined(
                    markedBy(milestone.awarded_by_role, milestone.coach_display_name, audience),
                    instantDay(milestone.awarded_at),
                  )}
                </span>
              </ChosenItem>
            ))}
          </ul>
        </section>
      )}

      {earned.session_seals.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-sessions">
          <h2 id="earned-sessions" className={HEADING}>Sessions</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.session_seals.map((seal) => (
              <ChosenItem key={seal.sessions} out={seal.out ?? true} onFlip={flip('session_seal', String(seal.sessions))}>
                {sealWords(seal.sessions, audience)}
                <span className={DETAIL}>{formatCalendarDay(seal.earned_on)}</span>
              </ChosenItem>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/*
 * AN ADULT'S OWN CARD (lane FLOORCARD, FC-3b; plan section 4). It draws what
 * GET /api/pilot/earned/me sends (adultEarnedItems.ts) and nothing else: only
 * the parts the reply names for the reader's role, each item with what earned
 * it. As above, a part with nothing in it is left out, and there is no total,
 * count or hours figure. A coach's own development goal is never shown as if
 * it were a certification (plan section 4): it is headed and marked as their
 * own goal, item by item, in a plain box rather than the brass one, and kept
 * away from the certifications when another part sits between them. The
 * headings and item words are PROPOSED wording.
 */

/** The reply, as the server types it (a type import: nothing of the server module reaches the page). */
export type AdultEarnedPayload = AdultEarnedItems;
export type AdultEarnedPart = AdultCardPart;

/** A coach's own goal: a plain box, not the brass one the certifications use. */
const OWN_GOAL_ITEM =
  'rounded-[var(--r-md)] border-2 border-dashed border-[color:var(--bone-300)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-100)]';

export function AdultEarnedCard({ earned }: { readonly earned: AdultEarnedPayload }) {
  const carries = (part: AdultEarnedPart, items: ReadonlyArray<unknown>) => earned.parts.includes(part) && items.length > 0;
  const certifications = carries('certifications', earned.certifications);
  const sessions = carries('sessions_coached', earned.sessions_coached);
  const drills = carries('drills_floor_tested', earned.drills_floor_tested);
  const goals = carries('development_goals_completed', earned.development_goals_completed);
  const familyGoals = carries('family_goals_met', earned.family_goals_met);

  if (!certifications && !sessions && !drills && !goals && !familyGoals) {
    return (
      <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
        {/* PROPOSED wording. The board's card says only this until FC-6. */}
        Nothing here yet.
      </p>
    );
  }

  return (
    <div className="space-y-[var(--s5)]">
      {familyGoals && (
        <section className={SECTION} aria-labelledby="earned-family-goals">
          <h2 id="earned-family-goals" className={HEADING}>Family goals met</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.family_goals_met.map((goal) => (
              <li key={goal.goal_id} className={ITEM}>
                {goal.title}
                <span className={DETAIL}>{joined(goal.child_name, instantDay(goal.completed_at))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {certifications && (
        <section className={SECTION} aria-labelledby="earned-certifications">
          <h2 id="earned-certifications" className={HEADING}>Certifications held</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.certifications.map((held) => (
              <li key={held.clearance_type_id} className={ITEM}>
                {held.name}
                <span className={DETAIL}>{joined(held.issuing_authority, `Issued ${formatCalendarDay(held.issued_on)}`)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sessions && (
        <section className={SECTION} aria-labelledby="earned-sessions-coached">
          <h2 id="earned-sessions-coached" className={HEADING}>Sessions coached</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.sessions_coached.map((seal) => (
              <li key={seal.sessions} className={ITEM}>
                {`${seal.sessions} sessions coached`}
                <span className={DETAIL}>{formatCalendarDay(seal.earned_on)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {drills && (
        <section className={SECTION} aria-labelledby="earned-drills">
          <h2 id="earned-drills" className={HEADING}>Drills floor-tested</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.drills_floor_tested.map((drill) => (
              <li key={drill.drill_id} className={ITEM}>
                {drill.name}
                <span className={DETAIL}>{joined(`Version ${drill.version}`, instantDay(drill.tested_at))}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {goals && (
        <section className={SECTION} aria-labelledby="earned-development-goals">
          <h2 id="earned-development-goals" className={HEADING}>Your own development goals, completed</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.development_goals_completed.map((goal) => (
              <li key={goal.goal_id} className={OWN_GOAL_ITEM}>
                {goal.title}
                <span className={DETAIL}>Your own goal, not a certification</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
