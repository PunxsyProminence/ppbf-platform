'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { addGymDays, formatGymDay, gymDayIso } from '@/src/lib/gymTime';

/*
 * ONE ATHLETE'S RECURRING PATTERNS AT A REVIEW POINT, READ ONLY (lane FPR-1,
 * CAP-O-018; plan PunxsyProminence/ppbf-platform#2478, Overwatch GO).
 *
 * From GET /api/pilot/coach/behaviour-patterns (staff only: the route's roles
 * and athlete check; OD-2026-10-17-022 ruling 2). The levels are the ruled
 * three, Emerging / Pattern / Established (OD-2026-10-17-027 ruling 1), and
 * show only at a review point, dated (OD-2026-11-21-004 LL-Q2 A): the coach
 * picks a gym day that has ended, never today, and every level is shown with
 * that date and its counts. Nothing here updates live or writes; it names the
 * bars' versions, never their threshold numbers. It is worked out from the
 * reports as recorded when it is opened, and says so: a report filed later for
 * an earlier day, or the taps of a window that closes later, can change a past
 * day's review.
 *
 * Unverified readings are shown and said not to count (OD-2026-10-17-027
 * ruling 3). Readings set aside for a person are said, never hidden. A failed
 * read says so and is never "no patterns"; an answer for another athlete or
 * another day is not drawn.
 */

type Row = Record<string, unknown>;
type Read =
  | { state: 'loading' }
  | { state: 'loaded'; payload: Row }
  | { state: 'not_shown' }
  | { state: 'unavailable' };

const isObject = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const humanize = (value: string) => value.replace(/_/g, ' ');

const TIER_ORDER = ['emerging', 'pattern', 'established'] as const;
const TIER_WORDS: Readonly<Record<string, string>> = { emerging: 'Emerging', pattern: 'Pattern', established: 'Established' };
const SHORTFALL_WORDS: Readonly<Record<string, string>> = {
  sessions: 'more sessions',
  coded_chances: 'more chances watched',
  share: 'showing in more of its chances',
  contexts: 'more settings',
  span: 'a longer span of days',
  observers: 'more calibrated coaches who agree',
  lapsed: 'it to show again (not shown lately)',
};
const NOT_EVALUATED_WORDS: Readonly<Record<string, string>> = {
  no_pattern_bar_in_force: 'No pattern bar is in force, so no review is worked out.',
  pattern_bar_unreadable: 'The pattern bar in force cannot be read, so no review is worked out.',
  calibration_bar_unreadable: 'The calibration bar in force cannot be read, so no review is worked out.',
};

const wordFor = (words: Readonly<Record<string, string>>, code: unknown): string =>
  (typeof code === 'string' && Object.prototype.hasOwnProperty.call(words, code) ? words[code] : humanize(String(code ?? '')) || 'not recorded');
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The last gym day that has ended. */
export function lastClosedGymDay(now = new Date()): string {
  return gymDayIso(addGymDays(now, -1)) ?? '';
}

/** What the level after the one met still needs (the first level when none is met). */
function nextNeeds(row: Row): string | null {
  const standings = isObject(row.standings) ? row.standings : {};
  const next = TIER_ORDER[TIER_ORDER.findIndex((tier) => tier === row.tier) + 1];
  if (!next) return null;
  const shortfalls = isObject(standings[next]) && Array.isArray(standings[next].shortfalls) ? standings[next].shortfalls : [];
  if (shortfalls.length === 0) return `${TIER_WORDS[next]} is not given yet: see below.`;
  return `For ${TIER_WORDS[next]} it still needs ${shortfalls.map((code) => wordFor(SHORTFALL_WORDS, code)).join(', ')}.`;
}

function Behaviour({ row }: { row: Row }) {
  const counts = isObject(row.counts) ? row.counts : {};
  const unverified = isObject(row.unverifiedCounts) ? row.unverifiedCounts : {};
  // Rounded down, so a share just under a bar never reads as meeting it.
  const share = typeof counts.share === 'number' ? `, ${Math.floor(counts.share * 100)}% of chances` : '';
  const span = typeof counts.spanDays === 'number' ? `, over ${plural(counts.spanDays, 'day', 'days')}` : '';
  const withheld = Array.isArray(row.withheld) ? row.withheld : [];
  const needs = nextNeeds(row);
  const notes: string[] = [];
  if (withheld.includes('VIDEO_CONTRADICTS_OBSERVER')) notes.push('Film disagrees with a coach’s report: no level is given until a person looks.');
  for (const code of withheld.filter((code) => code !== 'VIDEO_CONTRADICTS_OBSERVER')) notes.push(`Held back: ${humanize(String(code)).toLowerCase()}.`);
  if (num(row.heldForRulingConflictAttempts) > 0) notes.push(`${plural(num(row.heldForRulingConflictAttempts), 'attempt is', 'attempts are')} held for a ruling: no level is given until it is settled.`);
  if (num(row.disputedAttempts) > 0) notes.push(`${plural(num(row.disputedAttempts), 'attempt was', 'attempts were')} read both ways by the coaches: left out of the counts.`);
  if (num(row.uncountedDissentAttempts) > 0) notes.push(`${plural(num(row.uncountedDissentAttempts), 'other attempt was', 'other attempts were')} read both ways: for a person to look at.`);
  if (num(unverified.codedChances) > 0) notes.push(`Unverified: ${plural(num(unverified.codedChances), 'chance', 'chances')} from readings by coaches not yet calibrated together, or whose calibration has lapsed because they have not double-coded enough recently, or naming no coach (shown in ${num(unverified.occurrences)}): shown, not counted.`);
  if (row.calibrationBarInForce === false) notes.push('No calibration bar is in force, so no coach is calibrated and nothing counts yet.');
  if (row.singleObserver === true) notes.push('Only one coach has seen it.');
  if (num(counts.trailingMisses) > 0) notes.push(`Not shown in the last ${plural(num(counts.trailingMisses), 'chance', 'chances')}.`);
  return (
    <li className="space-y-[var(--s1)]">
      <p className="t-body">
        <span className="font-semibold">{typeof row.label === 'string' && row.label ? row.label : 'Unnamed behaviour'}</span>
        {' · '}<span className="font-semibold">{row.tier ? `Level: ${wordFor(TIER_WORDS, row.tier)}` : 'No level met'}</span>
      </p>
      <p className="t-body">
        Shown in {num(counts.occurrences)} of {plural(num(counts.codedChances), 'counted chance', 'counted chances')}{share},
        {' '}{plural(num(counts.sessions), 'session', 'sessions')}, {plural(num(counts.contexts), 'setting', 'settings')},
        {' '}{plural(num(counts.coaches), 'coach', 'coaches')}{span}.
      </p>
      {needs ? <p className="t-body">{needs}</p> : null}
      {notes.map((note) => <p key={note} className="t-body text-[color:var(--bone-300)]">{note}</p>)}
    </li>
  );
}

export default function BehaviourPatternReview({ athleteId }: { athleteId: string }) {
  const [maxDay] = useState(() => lastClosedGymDay());
  const [reviewDate, setReviewDate] = useState(maxDay);
  // Held with the athlete and day it is about: another athlete's or day's answer is never drawn.
  const [held, setHeld] = useState<{ key: string; read: Read } | null>(null);
  const key = `${athleteId}|${reviewDate}`;
  const read: Read = held !== null && held.key === key ? held.read : { state: 'loading' };

  useEffect(() => {
    const controller = new AbortController();
    const settle = (next: Read) => {
      if (!controller.signal.aborted) setHeld({ key, read: next });
    };
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/behaviour-patterns?athleteId=${encodeURIComponent(athleteId)}&reviewDate=${encodeURIComponent(reviewDate)}`,
          { credentials: 'include', signal: controller.signal },
        );
        // The route answers an athlete the caller may not reach exactly as one that does not exist.
        if (response.status === 403 || response.status === 404) return settle({ state: 'not_shown' });
        if (!response.ok) throw new Error('read');
        const payload: unknown = await response.json();
        if (!isObject(payload) || payload.reviewDate !== reviewDate || !Array.isArray(payload.behaviours)) throw new Error('read');
        if (!payload.behaviours.every(isObject)) throw new Error('read');
        settle({ state: 'loaded', payload });
      } catch {
        settle({ state: 'unavailable' });
      }
    })();
    return () => controller.abort();
  }, [athleteId, reviewDate, key]);

  const dayWords = formatGymDay(reviewDate) ?? reviewDate;
  let body: React.ReactNode;
  if (read.state === 'loading') body = <p className="t-body">Working out the review…</p>;
  else if (read.state === 'not_shown') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Patterns could not be shown for this athlete.</p>;
  } else if (read.state === 'unavailable') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">The pattern review could not be loaded. Try again.</p>;
  } else if (typeof read.payload.notEvaluated === 'string') {
    body = <p className="t-body">{wordFor(NOT_EVALUATED_WORDS, read.payload.notEvaluated)}</p>;
  } else {
    const rows = read.payload.behaviours as Row[];
    const bars = isObject(read.payload.bars) ? read.payload.bars : {};
    const version = (bar: unknown) => (isObject(bar) && typeof bar.version === 'number' ? `version ${bar.version}` : 'none in force');
    body = rows.length === 0
      ? <p className="t-body text-[color:var(--bone-300)]">No current behaviour reports of this athlete at this review day. Older reports are history and count toward no level.</p>
      : (
        <>
          <ul className="space-y-[var(--s3)]">
            {rows.map((row) => <Behaviour key={String(row.behaviourKey)} row={row} />)}
          </ul>
          <p className="t-body text-[color:var(--bone-300)]">
            Worked out with the bars in force now: pattern bar {version(bars.pattern)}, calibration bar {version(bars.calibration)}.
            {' '}From the reports as recorded now: a report filed later for an earlier day, or a window that closes later, can change this review.
          </p>
        </>
      );
  }

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" aria-labelledby="passbook-pattern-review">
      <h2 id="passbook-pattern-review" className="t-eyebrow">Patterns at review: {dayWords}</h2>
      <div className="field">
        <label className="t-label" htmlFor="pattern-review-date">Review day (a day that has ended)</label>
        <input id="pattern-review-date" type="date" className="input" value={reviewDate} max={maxDay}
          onChange={(event) => { if (event.target.value && event.target.value <= maxDay) setReviewDate(event.target.value); }} />
      </div>
      {body}
    </section>
  );
}
