import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateShort } from '@/src/lib/gymTime';
import { milestoneByKey, recognitionPhrase } from '@/src/shared/achievementPaths';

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
 * FLOOR MINIMUMS. No text under --t-md (19.1px). The card has no control; the
 * page around it carries the 55px taps.
 */

/** The page's name and path segment, held here once. Jason named it "Locker" (App Overwatch on PR 2415, 2026-12-04). */
export const EARNED_PAGE_NAME = 'Locker';
export const EARNED_PAGE_SLUG = 'locker';

export type EarnedAudience = 'athlete' | 'family';

export interface EarnedItemsPayload {
  session_seals: ReadonlyArray<{ sessions: number; earned_on: string }>;
  milestones: ReadonlyArray<{
    milestone_key: string;
    awarded_by_role: string;
    coach_display_name: string | null;
    note: string;
    awarded_at: string;
  }>;
  recognitions: ReadonlyArray<{
    recognition_id: string;
    coach_display_name: string;
    kind: string;
    note: string;
    created_at: string;
  }>;
  recognitions_capped: boolean;
  goals_reached: ReadonlyArray<{ goal_id: string; title: string; reached_at: string; why_it_matters?: string }>;
  one_percent_club: ReadonlyArray<{
    nomination_id: string;
    source: string;
    milestone_key: string | null;
    decided_at: string | null;
  }>;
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
}: {
  readonly earned: EarnedItemsPayload;
  readonly audience: EarnedAudience;
}) {
  const isFamily = audience === 'family';
  const milestones = listedMilestones(earned.milestones);
  const nothingYet =
    earned.session_seals.length === 0
    && milestones.length === 0
    && earned.recognitions.length === 0
    && earned.goals_reached.length === 0
    && earned.one_percent_club.length === 0;

  if (nothingYet) {
    return (
      <p className="text-[length:var(--t-md)] text-[color:var(--bone-300)]">
        {/* PROPOSED wording. */}
        {isFamily ? 'Nothing here yet.' : 'Nothing here yet. What you earn in this gym shows up here.'}
      </p>
    );
  }

  return (
    <div className="space-y-[var(--s5)]">
      {earned.recognitions.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-recognitions">
          {/* What a coach said comes first: the one thing here a person said to them (AthleteAchievements). */}
          {/* The panel's own heading and signature (AthleteAchievements.tsx). */}
          <h2 id="earned-recognitions" className={HEADING}>
            {isFamily ? 'What the coaches have said' : 'What your coaches have said'}
          </h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.recognitions.map((recognition) => {
              const phrase = recognitionPhrase(recognition.kind);
              return (
                <li key={recognition.recognition_id} className={ITEM}>
                  {isFamily ? phrase?.family ?? recognition.kind : phrase?.said ?? recognition.kind}
                  {recognition.note ? <span className={DETAIL}>“{recognition.note}”</span> : null}
                  <span className={DETAIL}>
                    — {recognition.coach_display_name}, {instantDay(recognition.created_at)}
                  </span>
                </li>
              );
            })}
          </ul>
          {earned.recognitions_capped && (
            <p className={DETAIL}>
              {/* PROPOSED wording. */}
              The newest are shown here. Older ones are still kept.
            </p>
          )}
        </section>
      )}

      {earned.one_percent_club.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-one-percent">
          <h2 id="earned-one-percent" className={HEADING}>1% Club</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.one_percent_club.map((membership) => (
              <li key={membership.nomination_id} className={ITEM}>
                1% Club
                <span className={DETAIL}>
                  {joined(
                    SOURCE_WORDS[membership.source],
                    membership.milestone_key ? milestoneWords(membership.milestone_key, audience) : null,
                    instantDay(membership.decided_at),
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {earned.goals_reached.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-goals">
          <h2 id="earned-goals" className={HEADING}>Goals reached</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.goals_reached.map((goal) => (
              <li key={goal.goal_id} className={ITEM}>
                {goal.title}
                {goal.why_it_matters ? <span className={DETAIL}>{goal.why_it_matters}</span> : null}
                <span className={DETAIL}>{instantDay(goal.reached_at)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {milestones.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-milestones">
          <h2 id="earned-milestones" className={HEADING}>Milestones</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {milestones.map((milestone) => (
              <li key={milestone.milestone_key} className={ITEM}>
                {milestoneWords(milestone.milestone_key, audience)}
                {milestone.note ? <span className={DETAIL}>“{milestone.note}”</span> : null}
                <span className={DETAIL}>
                  {joined(
                    markedBy(milestone.awarded_by_role, milestone.coach_display_name, audience),
                    instantDay(milestone.awarded_at),
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {earned.session_seals.length > 0 && (
        <section className={SECTION} aria-labelledby="earned-sessions">
          <h2 id="earned-sessions" className={HEADING}>Sessions</h2>
          <ul className="space-y-[var(--s2)]" role="list">
            {earned.session_seals.map((seal) => (
              <li key={seal.sessions} className={ITEM}>
                {sealWords(seal.sessions, audience)}
                <span className={DETAIL}>{formatCalendarDay(seal.earned_on)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
