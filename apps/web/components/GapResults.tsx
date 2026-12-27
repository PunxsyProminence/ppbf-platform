'use client';

// "Readings before and after" on a gap's card: whether the check-ins after the start day were higher than
// the ones before it (SHADOW U5 design, docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md sections 3 to 5 and 8).
// Staff only. The words are the design's; nothing here says that work helped, or judges a reading itself.
//
// Correctness is the server's. Here a result is only held back: while a start-day change is unanswered or
// pending, after a failed read, and when it is about an older start day than the one on the control.

import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import { ask, PENDING, type useGapStartDays } from '@/components/GapStartDay';
import type { GapOutcomeReason } from '@/src/server/pilot/gapOutcome';
import type { GapOutcomeChecks, GapOutcomeItem } from '@/src/server/pilot/gapOutcomeResults';

const ROUTE = '/api/pilot/progression/gap-outcomes';
/** While a change is pending, or after a failed read: again after 3 seconds, doubling to 30. */
const READ_AGAIN_MS = { first: 3_000, most: 30_000 };
const READING = 'Reading...';
const NOT_ASSESSED = 'Not assessed.';

type StartDays = ReturnType<typeof useGapStartDays>;
/** What a card shows: a result, or a line in its place ('' where the start-day control already says why). */
type Shown = { item: GapOutcomeItem | null; line: string };
/** `after` is the start-day read this one followed. */
type Read = { visit: number; after: StartDays['read']; items: GapOutcomeItem[] | null; refused: boolean };

/** What the page may show of one item, given the start day and the save its control shows. */
function shownOf(item: GapOutcomeItem, read: Read, startDays: StartDays): Shown {
  const stored = startDays.items?.find((entry) => entry.gap_id === item.gap_id);
  const save = startDays.saves[item.gap_id];
  if (save?.phase === 'sending' || save?.phase === 'held' || stored?.change_pending) return { item: null, line: '' };
  // After a definite answer, only a result read after it: the day, and so its version, may be the same as before.
  if ((read.after?.number ?? 0) < (startDays.settledBy[item.gap_id] ?? 0)) return { item: null, line: READING };
  // A gap the start days were read without has no day on a control: only days that could not be read make its result wait.
  const newest = read.after === startDays.read || (!stored && startDays.items !== null);
  if (item.change_pending) return { item: null, line: newest ? PENDING : READING };
  // A result from before the last start-day read stands only while it is about the very day on the control.
  const current = stored ? item.start_day_version === stored.start_day_version : newest && item.start_day_version >= (save?.version ?? 0);
  return current ? { item, line: '' } : { item: null, line: READING };
}

/**
 * Results are read after each start-day read: that is the read that knows who is signed in. Only while a save is out
 * are they read again alone; the save itself checks who is signed in before it is sent again.
 */
export function useGapResults(athleteId: string, gaps: readonly unknown[], startDays: StartDays) {
  const [read, setRead] = useState<Read | null>(null);
  const [due, setDue] = useState(0);
  const wait = useRef(READ_AGAIN_MS.first);
  // Null until the start days have been read, and again once the session or the access behind them has ended.
  const { visit, read: after } = startDays;

  useEffect(() => {
    wait.current = READ_AGAIN_MS.first;
  }, [visit]);

  // One read at a time: the next one, another athlete and leaving the page each end the one still out.
  useEffect(() => {
    if (visit === null) return undefined;
    const controller = new AbortController();
    void (async () => {
      const answer = await ask(`${ROUTE}?athlete_id=${encodeURIComponent(athleteId)}`, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setRead({
        visit,
        after,
        items: answer?.status === 200 && Array.isArray(answer.body.items) ? (answer.body.items as GapOutcomeItem[]) : null,
        refused: answer !== null && [401, 403, 404].includes(answer.status),
      });
    })();
    return () => controller.abort();
  }, [athleteId, visit, after, due]);

  const current = visit !== null && read?.visit === visit ? read : null;

  /** Whether this read has to be made again: it failed, or a card is waiting for a change or a newer day. */
  const unfinished = useEffectEvent((): boolean => {
    if (!current) return false;
    if (current.items === null) return !current.refused;
    return current.items.some((item) => shownOf(item, current, startDays).line !== '');
  });
  const readAgain = useEffectEvent(async () => {
    // A save reads the days itself: until it has its answer, only the results are read.
    if (!Object.values(startDays.saves).some((save) => save.phase === 'sending')) await startDays.readAgain();
    setDue((count) => count + 1);
  });
  const daysPending = startDays.read?.polling ?? false;
  useEffect(() => {
    // Not while a newer read is on its way, or the start days are being read again for a pending change: each brings one here.
    if (read?.after !== after || daysPending) return undefined;
    if (!unfinished()) {
      wait.current = READ_AGAIN_MS.first;
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(() => void readAgain(), wait.current);
      wait.current = Math.min(wait.current * 2, READ_AGAIN_MS.most);
    };
    const onVisibility = () => {
      wait.current = READ_AGAIN_MS.first;
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [read, after, daysPending]);

  // The start days are read first, and only for an athlete with gaps. Once that has ended, its own notice says why.
  const reading = visit === null ? athleteId !== '' && gaps.length > 0 && startDays.notice === null : !current;
  return {
    /** One line for the whole section, or ''. */
    notice: reading ? READING : current && current.items === null ? 'The before and after readings could not be read.' : '',
    /** Null: this gap has no section (a coach filed it by hand, or nothing is read). */
    shown(gapId: string): Shown | null {
      const item = current?.items?.find((entry) => entry.gap_id === gapId);
      return current && item ? shownOf(item, current, startDays) : null;
    },
  };
}

type Row = readonly [summary: string, detail: (before: number, after: number) => string];
const NOTHING_CLAIMED = () => 'Nothing is claimed either way.';
/** Design 4.3's table in its order: with more than one reason, the first row wins. */
const ROWS: readonly Row[] = [
  ['Too few earlier check-ins.', (before) => `Needs 5 before the start day; there ${before === 1 ? 'is' : 'are'} ${before}. The week that raised the gap and the start day are not counted. Waiting will not add more.`],
  ['Not enough check-ins after the start day yet.', (_before, after) => `${after} of 5 so far.`],
  ['The earlier readings were already moving.', () => 'When the readings before the start day are already on the move, a later change cannot be told apart from it.'],
  ['The checks could not judge these readings.', NOTHING_CLAIMED],
  ['The standard for judging this is not switched on.', () => 'An organization admin has to approve it.'],
  ['The approved standard does not apply here.', NOTHING_CLAIMED],
  ['No coach-recorded start day yet.', () => 'The comparison starts from the first day the work was actually done.'],
  ['The start day is before the gap was checked.', () => 'Before and after cannot be separated.'],
  ['The day this gap was checked was not kept.', () => 'This applies to gaps filed before the app kept that day.'],
  ['Some check-ins could not be read cleanly.', () => 'A reading has a day or value that cannot be used, or one day has two. Nothing was picked between them.'],
  ['This kind of gap is not covered.', () => 'Only "Load up, wellness down" gaps that were raised on energy can be checked today.'],
];
/** Each reason's row. Null: never a summary by itself. A new reason does not compile until it is placed here. */
const ROW_OF: Readonly<Record<GapOutcomeReason, number | null>> = {
  TOO_FEW_BASELINE_POINTS: 0,
  TOO_FEW_AFTER_POINTS: 1,
  SCD_BASELINE_UNSTABLE: 2,
  CDC_BASELINE_ALREADY_IMPROVING: 2,
  RULING_C_ABSTAINED: 3,
  SCD_PHASE_TOO_SHORT: 3,
  CDC_TOO_FEW_POINTS: 3,
  NO_RATIFIED_V2_BAR: 4,
  V2_BAR_REFUSED: 5,
  NOT_DELIVERED: 6,
  DELIVERY_BEFORE_EVALUATION: 7,
  EVALUATION_DAY_UNKNOWN: 8,
  UNREADABLE_DATA: 9,
  DUPLICATE_DAY: 9,
  NO_SUPPORTED_BASELINE_VARIANT: 10,
  TARGET_MEASURE_NOT_IN_TRIGGER: 10,
  EVENT_TRIGGERED: 10,
  NO_REPEATED_MEASURE: 10,
  NO_FIXED_DIRECTION: 10,
  STRADDLING_POINT_EXCLUDED: null,
  SCD_TESTS_DISAGREE: null,
  NOT_A_RULE_GAP: null,
};
/** The rows gapOutcome.ts reaches once it has chosen the check-ins: the readings are shown beside these. */
const LAST_ROW_WITH_READINGS = 5;

const MISSED = 'In simulations with this few readings, even meaningful improvements were often missed. This result does not establish that the athlete got worse.';
const ANSWERS: Readonly<Record<string, string>> = {
  effect_supported: 'Met its bar',
  effect: 'Met its bar',
  no_effect_detected: 'Did not meet its bar',
  no_effect: 'Did not meet its bar',
};
/** '' for an answer this screen does not know. */
const answerOf = (verdict: string) => (Object.hasOwn(ANSWERS, verdict) ? ANSWERS[verdict] : '');

interface CheckWords { name: string; answer: string; lines: string[] }
interface Words { summary: string; detail: string[]; checks: CheckWords[]; readings: string[] }

function checkWords({ singleCase, dualCriterion: dual }: GapOutcomeChecks): CheckWords[] {
  return [
    {
      name: 'Check 1: reading against reading',
      answer: answerOf(singleCase.verdict),
      lines: [
        'Compares every before reading with every after reading. To be met, enough of those pairs must favor the after reading, and an exact chance test must say a split that uneven is unlikely to be luck. It is not judged if the earlier readings were already moving steadily.',
        `${singleCase.improvedPairs} of ${singleCase.totalPairs} before/after pairs favor the after reading (ties count half). Needs at least ${singleCase.needed}.`,
      ],
    },
    {
      name: 'Check 2: against the earlier pattern',
      answer: answerOf(dual.verdict),
      lines: [
        'Carries the earlier average and the earlier trend forward, each raised by a small margin based on how much the earlier readings varied. To be met, enough after readings must be above both lines for that to be unlikely by chance, and the first three after readings must average higher than the last three before. It is not judged if the earlier readings were already improving.',
        `${dual.pointsBeyondBothLines} of ${dual.afterPoints} after readings are above both the earlier average and the earlier trend, each with a small margin.`
          + (dual.pointsNeeded === null ? '' : ` Needs ${dual.pointsNeeded}, and a step up straight away.`),
        ...(dual.immediacy === false ? ['The first three after-readings did not average higher than the last three before-readings.'] : []),
      ],
    },
  ];
}

/** A result in the design's words, or null for one this screen does not know: it is then never read as a result. */
export function gapResultWords({ outcome, reasons, checks, baseline, after }: GapOutcomeItem): Words | null {
  if (!reasons.every((reason) => Object.hasOwn(ROW_OF, reason))) return null;
  const before = baseline ?? [];
  const following = after ?? [];
  const listed = (values: readonly number[]) => (values.length > 0 ? values.join(', ') : 'none');
  const readings = [
    'Before: the last 5 energy check-ins before the start day, leaving out the 7 days that raised the gap. After: the first 5 after the start day. The start day itself is left out.',
    `Before: ${listed(before)}${before.length > 0 ? '' : '.'}`,
    `After: ${listed(following)}${following.length > 0 ? '' : '.'}`,
  ];
  const note = reasons.includes('STRADDLING_POINT_EXCLUDED') ? ['A check-in from the start day is left out.'] : [];

  if (outcome === 'unassessed') {
    const rows = reasons.flatMap((reason) => ROW_OF[reason] ?? []);
    if (rows.length === 0) return null;
    const row = Math.min(...rows);
    const [summary, detail] = ROWS[row];
    return {
      summary: `${NOT_ASSESSED} ${summary}`,
      detail: [
        detail(before.length, following.length),
        ...note,
        // On an abstention one check may have an answer, and one check alone is never offered as a result.
        ...(reasons.includes('RULING_C_ABSTAINED') ? [] : ['Neither check was run.']),
      ],
      checks: [],
      readings: row <= LAST_ROW_WITH_READINGS ? readings : [],
    };
  }

  const answered = checks ? checkWords(checks) : [];
  if (answered.length === 0 || answered.some((check) => !check.answer)) return null;
  const told = (summary: string, ...detail: string[]): Words => ({ summary, detail: [...detail, ...note], checks: answered, readings });
  if (outcome === 'improvement_supported') {
    return told(
      'Energy check-ins were higher after. Both checks met their bar.',
      `This compares ${before.length} check-ins before the start day with ${following.length} after. It does not show why the readings changed, or that the change will last.`,
    );
  }
  if (outcome !== 'no_improvement_shown') return null;
  return reasons.includes('SCD_TESTS_DISAGREE')
    ? told('No improvement claimed. The two checks disagree.', `One check met its bar and the other did not, so the app claims nothing. ${MISSED}`)
    : told('No improvement shown by these readings.', `${MISSED} It is not a finding against the drill.`);
}

export function GapResults({ gapId, gapName, results }: Readonly<{
  gapId: string;
  gapName: string;
  results: ReturnType<typeof useGapResults>;
}>) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const shown = results.shown(gapId);
  const words = shown?.item ? gapResultWords(shown.item) : null;
  const action = `${open ? 'Hide' : 'Show'} the readings check`;
  return (
    <div data-surface="kiosk" data-testid={`gap-results-${gapId}`}>
      {shown ? <h3 className="t-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]">Readings before and after</h3> : null}
      {/* On every card from the start, so a screen reader is already listening when a line is written into it. */}
      <p role="status" className="t-body text-[color:var(--bone-200)]">{shown?.line}</p>
      {shown?.item ? <p className="t-body text-[color:var(--bone-200)]">{words?.summary ?? NOT_ASSESSED}</p> : null}
      {words ? (
        <>
          <button
            type="button"
            className="btn btn--ghost mt-[var(--s2)]"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            aria-label={`${action}: ${gapName}`}
            onClick={() => setOpen(!open)}
          >
            {action}
          </button>
          {open ? (
            <div id={detailId} className="mt-[var(--s3)] space-y-[var(--s2)]">
              {words.detail.map((line) => <p key={line} className="t-body text-[color:var(--bone-200)]">{line}</p>)}
              {words.checks.map((check) => (
                <div key={check.name}>
                  <p className="t-body font-semibold text-[color:var(--bone-100)]">{check.name}</p>
                  <p className="t-body text-[color:var(--bone-100)]">{check.answer}</p>
                  {check.lines.map((line) => <p key={line} className="t-body text-[color:var(--bone-200)]">{line}</p>)}
                </div>
              ))}
              {words.readings.map((line) => <p key={line} className="t-body text-[color:var(--bone-200)]">{line}</p>)}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
