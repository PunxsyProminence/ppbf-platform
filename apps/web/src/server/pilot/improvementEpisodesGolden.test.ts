/**
 * Golden vectors for the episode (SHADOW item 21, slice 2a; docs/current/SHADOW_IMPROVE_DESIGN.md section 4.1, rule 2's
 * two versions from section 4.4).
 *
 * The simulation (slice 3) will run a Python copy of improvementEpisodes.ts, and it must give the same answers. This suite
 * writes what the TypeScript gives for a fixed set of made-up records to research/sim/golden/improvement_episodes.json and
 * fails when the file no longer matches. Each case also carries the reasons a person wrote down for it before the run, and
 * the cases about which readings a phase takes also carry its days, sessions and change, so a wrong answer of those kinds
 * cannot be written into the file without this suite failing. The Python copy, research/sim/ppbf_sim/improvement_episodes.py,
 * is held to this file by research/sim/tests/test_improvement_episodes_golden.py; its section is in research/sim/README.md.
 *
 * NO POLICY LIVES HERE. N and the after-time limit are chosen to land on an edge, not values anyone approved. Every
 * record is made up.
 *
 * To regenerate after a deliberate change:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementEpisodesGolden
 * and commit the file.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  buildEpisodes,
  EPISODE_REASONS,
  TARGET_REASONS,
  type EpisodeExecution,
  type EpisodeInput,
  type EpisodeReading,
  type EpisodeDisputedSession,
  type EpisodeReason,
  type EpisodeRules,
  type EpisodeSplitSession,
  type EpisodesResult,
  type EpisodeTarget,
  type RecordedOption,
  type TargetReason,
} from './improvementEpisodes';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/improvement_episodes.json');

/** Gym day n, counted from 1 April 2026. */
const D = (n: number): string => new Date(Date.UTC(2026, 3, 1 + n)).toISOString().slice(0, 10);
const energy = (days: readonly number[], values: readonly number[] = []): EpisodeReading[] => (
  days.map((day, i) => ({ day: D(day), value: values[i] ?? 3, observers: null }))
);
/** Coach-observed readings, one report each at 17:30:00 unless `times` says otherwise (a list for several reports; null
 * for not known; undefined leaves the field out). */
const behaviour = (
  days: readonly number[],
  coaches: (day: number) => string[] | null,
  times: (day: number, i: number) => string | readonly string[] | null | undefined = () => '17:30:00',
): EpisodeReading[] => days.map((day, i) => {
  const time = times(day, i);
  return { day: D(day), value: (i % 4) / 4, observers: coaches(day), ...(time === undefined ? {} : { times: typeof time === 'string' ? [time] : time }) };
});

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const A: RecordedOption = { kind: 'drill', lineage: 'drill-a', version: 1, demandLevel: 'B' };
const B: RecordedOption = { kind: 'drill', lineage: 'drill-b', version: 3, demandLevel: null };
const C: RecordedOption = { kind: 'drill', lineage: 'drill-c', version: 1, demandLevel: null };

const target = (over: Partial<EpisodeTarget> = {}): EpisodeTarget => ({
  kind: 'energy', better: 'increase', chosenDay: D(9), askDays: [D(9)], trigger: null, ...over,
});
const work = (over: Partial<EpisodeExecution> = {}): EpisodeExecution => ({
  id: 'e1',
  adherence: 'delivered_as_planned',
  startDay: null,
  option: A,
  recordedDay: D(10),
  acceptance: { option: A, day: D(10) },
  sessionDays: [D(20), D(22)],
  confounded: false,
  ...over,
});
/** Five readings after the accept day (11 to 15) and five after the last session (23 to 27). */
const BASE_READINGS = energy([...range(11, 15), ...range(23, 27)], [2, 2, 3, 2, 3, 4, 4, 3, 4, 5]);
const STRICT: EpisodeRules = { rule2: { version: 'strict' }, afterWithinDays: null };
const lighter = (lastN: number): EpisodeRules => ({ rule2: { version: 'lighter', lastN }, afterWithinDays: null });

type Want = Readonly<Record<string, readonly EpisodeReason[]>> | { readonly target: readonly TargetReason[] } | { readonly throws: string };

/**
 * Hand-written days (as day numbers) of each phase, the sessions counted and, where given: the change, the days from
 * the first session to the last, the last five days listed before the first session, and a starting level of null
 * (with no change) where rule 3 clears it.
 */
type Phases = Readonly<Record<string, {
  readonly before: readonly number[]; readonly after: readonly number[]; readonly sessions: number; readonly change?: number;
  readonly days?: number; readonly lastFive?: readonly number[]; readonly level?: null;
  /** Whether the work counts as chosen through "Show options" (8226857496, ruling 2). */
  readonly chosen?: boolean;
}>>;

interface GoldenCase {
  readonly id: string;
  readonly why: string;
  readonly input: EpisodeInput;
  readonly rules: EpisodeRules;
  /** What was expected before the run: each execution's reasons, the target's, or the error. */
  readonly want: Want;
  readonly phases?: Phases;
  /** How many episodes rule 4 removed, written by hand. */
  readonly removed?: number;
}

const FIVE_FIVE = { before: range(11, 15), after: range(23, 27) };

const base = (over: Partial<EpisodeInput> = {}): EpisodeInput => ({
  target: target(), readings: BASE_READINGS, executions: [work()], splitSessions: [], allDisputedSessions: [], ...over,
});
const PHASES = [...range(11, 15), ...range(23, 27)];
/** A behaviour case on the usual phases with the five times before and the five after. */
const timed = (before: readonly string[], after: readonly string[]): EpisodeInput => base({
  target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i < 5 ? before[i] : after[i - 5])),
});

/** A session on two gym days (improvementRawFacts.ts SplitSession). */
const split = (...days: number[]): EpisodeSplitSession => ({ sessionId: `split-${days.join('-')}`, days: days.map(D) });
/** A session with only disputed reports: no reading, but clocks and coaches (improvementRawFacts.ts AllDisputedSession). */
const disputed = (day: number, times: readonly string[] | null, observers: readonly string[] = ['c1']): EpisodeDisputedSession => (
  { sessionId: `disputed-${day}`, day: D(day), times, observers }
);
/** Behaviour at 09:00, ten readings before (days 1 to 10, so "before" is 6 to 10) and five after (23 to 27). */
const tenBefore = (sessions: readonly EpisodeDisputedSession[]): EpisodeInput => base({
  target: target({ kind: 'behaviour', chosenDay: D(0), askDays: [D(0)] }),
  executions: [work({ recordedDay: D(0), acceptance: { option: A, day: D(0) } })],
  readings: behaviour([...range(1, 10), ...range(23, 27)], () => ['c1'], () => '09:00:00'),
  allDisputedSessions: sessions,
});
/** Behaviour at 17:30 on the usual days, with the split sessions given. */
const usualSplit = (sessions: readonly EpisodeSplitSession[], days: readonly number[] = PHASES): EpisodeInput => base({
  target: target({ kind: 'behaviour' }), readings: behaviour(days, () => ['c1']), splitSessions: sessions,
});

const CASES: GoldenCase[] = [
  {
    id: 'strict-usable', why: 'five readings after the accept day, five after the last session', input: base(), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6, days: 2, lastFive: range(11, 15) } },
  },
  {
    id: 'strict-reading-on-accept-day', why: 'a reading on the accept day is left out, so only four remain; the last five before the first session are still listed',
    input: base({ readings: energy([...range(10, 14), ...range(23, 27)]) }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: range(11, 14), after: range(23, 27), sessions: 2, lastFive: range(10, 14) } },
  },
  {
    id: 'strict-reading-on-first-session-day', why: 'a reading on the first session day is in neither phase, and not among the last five listed before it',
    input: base({ readings: energy([...range(11, 15), 20, ...range(23, 27)]) }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, lastFive: range(11, 15) } },
  },
  {
    id: 'strict-chosen-after-sessions', why: 'the target chosen and asked about on day 50, after this hand-picked work: asking again later never changes a past episode, so the recorded day 10 is the anchor',
    input: base({ target: target({ chosenDay: D(50), askDays: [D(50)] }), executions: [work({ acceptance: null })] }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'strict-chosen-on-first-session-day', why: 'a target chosen on the first session day counts, as an ask on that day does: a day cannot say which came first',
    input: base({ target: target({ chosenDay: D(20), askDays: [] }), executions: [work({ acceptance: null })] }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'strict-reading-between-sessions', why: 'a reading between the first and the last session is in neither phase',
    input: base({ readings: energy([...range(11, 15), 21, ...range(23, 27)], [2, 2, 3, 2, 3, 5, 4, 4, 3, 4, 5]) }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'strict-reading-on-last-session-day', why: 'a reading on a stored session day is in neither phase, so only four after',
    input: base({ readings: energy([...range(11, 15), ...range(22, 26)]) }), rules: STRICT, want: { e1: ['TOO_FEW_AFTER'] },
  },
  {
    id: 'two-sessions-one-day', why: 'two sessions on one day are counted as two',
    input: base({ executions: [work({ sessionDays: [D(22), D(20), D(20)] })] }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 3, days: 2 } },
  },
  {
    id: 'hand-picked-no-acceptance', why: 'hand-picked work uses the day the option was recorded',
    input: base({ executions: [work({ acceptance: null, recordedDay: D(12) })] }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'hand-picked-accepted-later-other-option', why: 'an acceptance of another option on day 12, after the recorded day 10: the work is hand-picked and uses its recorded day',
    input: base({ executions: [work({ acceptance: { option: B, day: D(12) } })] }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'lighter-hand-picked-accepted-later-other-option', why: 'the same under the lighter rule: the last two up to the recorded day 10 are none, and the accept day 12 is not read',
    input: base({ executions: [work({ acceptance: { option: B, day: D(12) } })] }), rules: lighter(2), want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'hand-picked-other-kind', why: 'an acceptance of another kind is not the recorded option',
    input: base({ executions: [work({ acceptance: { option: { ...A, kind: 'workout' }, day: D(5) }, recordedDay: D(12) })] }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'hand-picked-other-lineage', why: 'an acceptance of another lineage is not the recorded option',
    input: base({ executions: [work({ acceptance: { option: { ...A, lineage: 'drill-z' }, day: D(5) }, recordedDay: D(12) })] }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'hand-picked-other-version', why: 'an acceptance of another version is not the recorded option, so the recorded day counts',
    input: base({ executions: [work({ acceptance: { option: { ...A, version: 2 }, day: D(5) }, recordedDay: D(12) })] }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'hand-picked-other-level', why: 'an acceptance at another demand level is not the recorded option',
    input: base({ executions: [work({ acceptance: { option: { ...A, demandLevel: 'C' }, day: D(5) }, recordedDay: D(12) })] }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'chosen-recorded-day-ignored', why: 'chosen through Show options: the accept day counts, a later recorded day does not',
    input: base({ executions: [work({ recordedDay: D(18) })] }), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'strict-chosen-day-latest', why: 'the day the coach chose the target is one of the four days',
    input: base({ target: target({ chosenDay: D(12), askDays: [] }) }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'strict-ask-before-first-session', why: 'the last ask before the first session is one of the four days',
    input: base({ executions: [work({ acceptance: null, recordedDay: D(10) })], target: target({ askDays: [D(9), D(13)] }) }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'strict-ask-after-first-session', why: 'an ask after the first session does not count',
    input: base({ executions: [work({ acceptance: null, recordedDay: D(10) })], target: target({ askDays: [D(9), D(21)] }) }), rules: STRICT,
    want: { e1: [] },
  },
  {
    id: 'strict-ask-on-first-session-day', why: 'an ask on the first session day counts as before it, and leaves nothing before',
    input: base({ executions: [work({ acceptance: null, recordedDay: D(10) })], target: target({ askDays: [D(20)] }) }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'strict-no-start-day', why: 'no chosen day, no ask, no acceptance and no recorded day: nothing shows whether it began at a low point',
    input: base({ target: target({ chosenDay: null, askDays: [] }), executions: [work({ acceptance: null, recordedDay: null })] }), rules: STRICT,
    want: { e1: ['OPTION_NOT_RECORDED', 'NO_START_DAY'] },
  },
  {
    id: 'strict-gap-trigger', why: 'a rule gap: the three days ending on the evaluation day raised it and are left out',
    input: base({ target: target({ trigger: { evaluationDay: D(16), firingSideDays: 3 } }), readings: energy([...range(11, 19), ...range(23, 27)]) }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { before: [12, 13, 17, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'strict-gap-trigger-too-few', why: 'the trigger days leave four before',
    input: base({ target: target({ trigger: { evaluationDay: D(16), firingSideDays: 3 } }), readings: energy([...range(11, 17), ...range(23, 27)]) }),
    rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'too-few-after', why: 'four readings after the last session',
    input: base({ readings: energy([...range(11, 15), ...range(23, 26)]) }), rules: STRICT, want: { e1: ['TOO_FEW_AFTER'] },
  },
  {
    id: 'after-limit-edge-in', why: 'the fifth reading after is seven days after the last session, and the limit is seven',
    input: base({ readings: energy([...range(11, 15), 23, 24, 25, 26, 29]) }), rules: { ...STRICT, afterWithinDays: 7 }, want: { e1: [] },
  },
  {
    id: 'after-limit-edge-out', why: 'the same reading with a limit of six is too late',
    input: base({ readings: energy([...range(11, 15), 23, 24, 25, 26, 29]) }), rules: { ...STRICT, afterWithinDays: 6 }, want: { e1: ['TOO_FEW_AFTER'] },
  },
  {
    id: 'not-delivered', why: 'rule 1: not delivered, so no session days',
    input: base({ executions: [work({ adherence: 'not_delivered', sessionDays: [] })] }), rules: STRICT, want: { e1: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'not-delivered-with-session-days', why: 'session days are delivered sessions, so work not delivered that has them cannot be read',
    input: base({ executions: [work({ adherence: 'not_delivered' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'delivery-unknown', why: 'rule 1', input: base({ executions: [work({ adherence: 'unknown' })] }), rules: STRICT, want: { e1: ['NOT_DELIVERED'] } },
  { id: 'under-delivered', why: 'under-delivered is delivered', input: base({ executions: [work({ adherence: 'under_delivered' })] }), rules: STRICT, want: { e1: [] } },
  { id: 'no-option', why: 'rule 1', input: base({ executions: [work({ option: null })] }), rules: STRICT, want: { e1: ['OPTION_NOT_RECORDED'] } },
  { id: 'no-session-days', why: 'rule 1', input: base({ executions: [work({ sessionDays: [] })] }), rules: STRICT, want: { e1: ['NO_SESSION_DAYS'] } },
  {
    id: 'confounded', why: 'the coach called it confounded', input: base({ executions: [work({ confounded: true })] }), rules: STRICT, want: { e1: ['CONFOUNDED'] },
    removed: 1,
  },
  {
    id: 'other-work-in-span', why: 'other work on the target inside the span',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(24)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-on-span-end', why: 'other work on the day of the fifth reading after is inside the span',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(27)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_AFTER'] },
  },
  {
    id: 'other-work-after-span', why: 'other work begun the day after the span, on its session day, is outside it',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, startDay: D(28), sessionDays: [D(28)] })] }), rules: STRICT,
    want: { e1: [], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_AFTER'] }, removed: 0,
  },
  {
    id: 'other-work-no-start-after-span', why: 'other work recorded on day 6 with no start day and its session on day 30 began on a day not known, so it may fall in the span',
    input: base({ executions: [work(), work({ id: 'other', acceptance: null, recordedDay: D(6), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-recorded-after-span', why: 'the same work recorded on day 29, after the span: a record can be written after the sessions it records (route 10), so it may still fall in the span',
    input: base({ executions: [work(), work({ id: 'other', acceptance: null, recordedDay: D(29), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-recorded-after-its-session', why: 'other work recorded on day 30 with sessions on days 28 and 30: the record came after a session, so it dates nothing',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: null, recordedDay: D(30), sessionDays: [D(28), D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-accepted-after-span', why: 'other work chosen through Show options and accepted on day 29: starting the work is later than accepting (7.2), so it began after the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(29) }, recordedDay: D(29), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: [], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 0,
  },
  {
    id: 'other-work-no-start-accepted-on-span-end', why: 'the same work accepted on day 27, the last day of the span, and recorded on day 29: it may have started that day',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(27) }, recordedDay: D(29), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-accepted-in-span-recorded-after', why: 'the same work accepted on day 12, in the span, and recorded on day 30: its acceptance, not its record, bounds its start',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(12) }, recordedDay: D(30), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-hand-picked-accepted-after-span', why: 'other work that came from an acceptance on day 29 of another option than the one recorded: it is hand-picked for rule 2, but it still began after its acceptance (7.2), after the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: A, day: D(29) }, recordedDay: D(29), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: [], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 0,
  },
  {
    id: 'other-work-no-start-accepted-after-its-session', why: 'other work accepted on day 29 but with a session on day 28: a session came before the acceptance, so it bounds nothing, and the work may have begun in the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(29) }, recordedDay: D(30), sessionDays: [D(28), D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-accepted-after-its-session-stored-out-of-order', why: 'the same with its session days stored as day 30, then day 28: the first session is day 28, before the acceptance, so it bounds nothing',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(29) }, recordedDay: D(30), sessionDays: [D(30), D(28)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-start-after-its-session', why: 'other work with a start day of 40 but a session on day 30: a session came first, so the start day dates nothing, and the work may have begun in the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: null, startDay: D(40), recordedDay: D(40), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-start-after-its-session-stored-out-of-order', why: 'the same with a start day of 40 and its session days stored as day 45, then day 30: the first session is day 30, before the start day, so the start day dates nothing',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: null, startDay: D(40), recordedDay: D(40), sessionDays: [D(45), D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-start-after-its-sessions', why: 'other work held on days 3 and 4, recorded on day 12 with the "now" tap, which stores day 12 as its start: it began by day 3, so day 12 dates nothing, and the work covers days 3 and 4, before the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: null, startDay: D(12), recordedDay: D(12), sessionDays: [D(3), D(4)] })] }), rules: STRICT,
    want: { e1: [], other: ['TOO_FEW_BEFORE'] }, removed: 0,
    phases: { e1: { before: range(11, 15), after: range(23, 27), sessions: 2, change: 1.6 } },
  },
  {
    id: 'other-work-accepted-on-its-first-session-day', why: 'other work with no start day, accepted on day 30, the day of its only session: it began after its acceptance (7.2), so on day 30 whichever came first that day, after the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(30) }, startDay: null, recordedDay: D(30), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: [], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 0,
    phases: { e1: { before: range(11, 15), after: range(23, 27), sessions: 2, change: 1.6 } },
  },
  {
    id: 'other-work-session-days-out-of-order', why: 'other work storing its session days out of order, day 30 then day 5: it covers the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(29) }, recordedDay: D(29), sessionDays: [D(30), D(5)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'confounded-short-before-not-counted', why: 'a confounded episode with only four readings before was not read for rule 4, so it is not counted as removed',
    input: base({ readings: energy([...range(11, 14), ...range(23, 27)]), executions: [work({ confounded: true })] }), rules: STRICT,
    want: { e1: ['TOO_FEW_BEFORE', 'CONFOUNDED'] }, removed: 0,
  },
  {
    id: 'other-work-no-start-no-days', why: 'other work with no start day, no recorded day and no acceptance, and a session on day 30: nothing dates it',
    input: base({ executions: [work(), work({ id: 'other', acceptance: null, recordedDay: null, sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-no-start-recorded-on-span-end', why: 'the same work recorded on day 27, the last day of the span: a day cannot say which came first, so it may fall in it',
    input: base({ executions: [work(), work({ id: 'other', acceptance: null, recordedDay: D(27), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-delivered-no-session-days', why: 'delivered work started on day 5 that stores no session days held sessions on days not known after day 5, so it may fall in the span',
    input: base({ executions: [work(), work({ id: 'other', startDay: D(5), sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['NO_SESSION_DAYS'] }, removed: 1,
  },
  {
    id: 'other-work-delivered-no-session-days-after', why: 'the same work started on day 30, after the span: its sessions came after its start',
    input: base({ executions: [work(), work({ id: 'other', startDay: D(30), sessionDays: [] })] }), rules: STRICT,
    want: { e1: [], other: ['NO_SESSION_DAYS'] }, removed: 0,
  },
  {
    id: 'other-work-before-span', why: 'other work the day before the first reading before is outside it',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(10)] })] }), rules: STRICT,
    want: { e1: [], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_BEFORE'] },
  },
  {
    id: 'other-work-not-delivered', why: 'work that was not delivered is not other work, and is not "not placed" either',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', sessionDays: [] })] }), rules: STRICT,
    want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'other-work-unplaced', why: 'other work with no day cannot be shown to be outside the span',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'unknown', sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 1,
  },
  {
    id: 'other-work-start-day-only', why: 'other work started inside the span with no session yet',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'unknown', startDay: D(25), sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'other-work-on-span-start', why: 'other work on the day of the first reading before is inside the span',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(11)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_BEFORE'] },
  },
  {
    id: 'other-work-not-delivered-started-in-span', why: 'work never delivered that was started inside the span falls in it by its start day',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', startDay: D(25), sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'other-work-not-delivered-start-before-its-acceptance', why: 'work never delivered, with a start day of 5 stored though it was accepted on day 25: work not delivered falls in the span only by a start day it stores, and day 5 is before the span, so it is not other work here',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(25) }, adherence: 'not_delivered', startDay: D(5), recordedDay: D(25), sessionDays: [] })] }), rules: STRICT,
    want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 0,
  },
  {
    id: 'other-work-not-delivered-no-start-accepted-in-span', why: 'work never delivered with no start day, accepted on day 25: rule 4 asks for an intervention, and none was delivered, so it is not other work',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(25) }, adherence: 'not_delivered', startDay: null, recordedDay: D(25), sessionDays: [] })] }), rules: STRICT,
    want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 0,
  },
  {
    id: 'other-work-not-delivered-contradicted-start-in-span', why: 'work never delivered, with a start day of 15 stored though it was accepted on day 25: the day is still one it may have begun, and it is in the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(25) }, adherence: 'not_delivered', startDay: D(15), recordedDay: D(25), sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 1,
  },
  {
    id: 'other-work-contradicted-start-in-span', why: 'delivered work with a start day of 15 stored though it was accepted on day 28, and a session on day 30: the start day is still one it may have begun, so it covers the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(28) }, startDay: D(15), recordedDay: D(28), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-start-before-its-acceptance-after-span', why: 'other work started on day 28, with a session on day 30, but accepted on day 31: the start day is before the acceptance and the acceptance after the session, so neither dates it, and it may have begun in the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(31) }, startDay: D(28), recordedDay: D(31), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] }, removed: 1,
  },
  {
    id: 'other-work-unknown-no-days-accepted-after-span', why: 'work of unknown delivery with no days at all, accepted on day 29: it began after the span (7.2), and any sessions after that, so it is placed after the span',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(29) }, adherence: 'unknown', startDay: null, recordedDay: D(29), sessionDays: [] })] }), rules: STRICT,
    want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 0,
  },
  {
    id: 'other-work-unknown-no-days-accepted-on-span-end', why: 'the same accepted on day 27, the span\'s last day: it may have begun in the span, so it cannot be placed',
    input: base({ executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(27) }, adherence: 'unknown', startDay: null, recordedDay: D(29), sessionDays: [] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] }, removed: 1,
  },
  {
    id: 'no-session-days-confounded', why: 'no session day, and the coach called it confounded: both are listed',
    input: base({ executions: [work({ sessionDays: [], confounded: true })] }), rules: STRICT, want: { e1: ['NO_SESSION_DAYS', 'CONFOUNDED'] },
  },
  {
    id: 'other-work-covers-span', why: 'other work with sessions on days 5 and 30 covers the whole span',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(5), D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] },
  },
  {
    id: 'other-work-start-day-before-sessions', why: 'other work started on day 25, inside the span, with its one session on day 30: it covers days 25 to 30',
    input: base({ executions: [work(), work({ id: 'other', option: null, acceptance: null, startDay: D(25), sessionDays: [D(30)] })] }), rules: STRICT,
    want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_AFTER'] },
  },
  {
    id: 'reading-shared', why: 'two otherwise usable episodes would both use the readings of days 18 to 21',
    input: {
      target: target({ askDays: [D(9), D(17)] }),
      readings: energy([...range(11, 15), ...range(17, 22), ...range(24, 28)]),
      executions: [
        work({ sessionDays: [D(16)] }),
        work({ id: 'e2', option: B, recordedDay: D(17), acceptance: { option: B, day: D(17) }, startDay: D(23), sessionDays: [D(23)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: STRICT, want: { e1: ['READING_SHARED'], e2: ['READING_SHARED'] },
    phases: {
      e1: { before: range(11, 15), after: range(17, 21), sessions: 1, level: null },
      e2: { before: range(18, 22), after: range(24, 28), sessions: 1, level: null },
    },
  },
  {
    id: 'reading-shared-later-ask-frees', why: 'the same with one more ask on day 22, after e1\'s span but before e2\'s first session: e2 now leaves out every reading up to day 22, so it has no "before" and uses no reading, and e1 shares none',
    input: {
      target: target({ askDays: [D(9), D(17), D(22)] }),
      readings: energy([...range(11, 15), ...range(17, 22), ...range(24, 28)]),
      executions: [
        work({ sessionDays: [D(16)] }),
        work({ id: 'e2', option: B, recordedDay: D(17), acceptance: { option: B, day: D(17) }, startDay: D(23), sessionDays: [D(23)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: STRICT, want: { e1: [], e2: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: range(11, 15), after: range(17, 21), sessions: 1, change: 0 } },
  },
  {
    id: 'reading-not-shared', why: 'with one more reading between them, each has its own',
    input: {
      target: target({ askDays: [D(9), D(21)] }),
      readings: energy([...range(11, 15), ...range(17, 26), ...range(28, 32)]),
      executions: [
        work({ sessionDays: [D(16)] }),
        work({ id: 'e2', option: B, recordedDay: D(21), acceptance: { option: B, day: D(21) }, startDay: D(27), sessionDays: [D(27)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: STRICT, want: { e1: [], e2: [] },
  },
  {
    id: 'behaviour-same-coaches', why: 'the same two coaches before and after',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day % 2 ? ['c1', 'c2'] : ['c2', 'c1'])) }),
    rules: STRICT, want: { e1: [] },
  },
  {
    id: 'behaviour-coaches-differ', why: 'a third coach after',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day === 25 ? ['c1', 'c3'] : ['c1'])) }),
    rules: STRICT, want: { e1: ['OBSERVERS_DIFFER'] },
  },
  {
    id: 'behaviour-coach-extra-before', why: 'a second coach on one reading before only: the coaches are compared both ways',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day === 12 ? ['c1', 'c2'] : ['c1'])) }),
    rules: STRICT, want: { e1: ['OBSERVERS_DIFFER'] },
  },
  {
    id: 'behaviour-coach-unrecorded', why: 'a reading that names no coach',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day === 12 ? null : ['c1'])) }),
    rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'behaviour-coaches-swapped', why: 'one coach before and another after: the same number of coaches is not the same coaches',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day < 20 ? ['c1'] : ['c2'])) }),
    rules: STRICT, want: { e1: ['OBSERVERS_DIFFER'] },
  },
  {
    id: 'behaviour-coach-blank', why: 'a coach of only spaces names no coach',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day === 24 ? ['  '] : ['c1'])) }),
    rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'behaviour-coach-blank-beside-named', why: 'a blank coach beside a named one is not a recorded coach',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1', '  ']) }), rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'behaviour-coach-list-empty', why: 'a reading with an empty list of coaches names no coach either',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27)], (day) => (day === 24 ? [] : ['c1'])) }),
    rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'behaviour-two-sessions-one-day', why: 'two behaviour readings on one day are two readings',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12, 12, 13, 14, 23, 23, 24, 25, 26], () => ['c1']) }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { before: [11, 12, 12, 13, 14], after: [23, 23, 24, 25, 26], sessions: 2 } },
  },
  {
    id: 'behaviour-day-split-before', why: 'the fifth reading before is one of two on day 11, and which came first is not known',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 11, 12, 13, 14, 15, ...range(23, 27)], () => ['c1']) }),
    rules: STRICT, want: { e1: ['DAY_SPLIT'] },
  },
  {
    id: 'behaviour-day-split-after', why: 'the fifth reading after is one of two on day 27',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), ...range(23, 27), 27], () => ['c1']) }),
    rules: STRICT, want: { e1: ['DAY_SPLIT'] },
  },
  {
    id: 'behaviour-day-whole-outside', why: 'two readings on day 10, the day before the five before, split nothing',
    input: base({ target: target({ kind: 'behaviour', chosenDay: D(8), askDays: [D(8)] }), executions: [work({ recordedDay: D(9), acceptance: { option: A, day: D(9) } })],
      readings: behaviour([10, 10, ...range(11, 15), ...range(23, 27)], () => ['c1']) }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2 } },
  },
  {
    id: 'behaviour-time-missing', why: 'rule 5, TIMING-4: one reading in a phase has no time',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (day) => (day === 24 ? null : '17:30:00')) }),
    rules: STRICT, want: { e1: ['TIMING_UNDEFINED'] },
  },
  {
    id: 'behaviour-time-absent', why: 'readings with no times field: their clocks are not known, so the behaviour episode is unusable',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], () => undefined) }),
    rules: STRICT, want: { e1: ['TIMING_UNDEFINED'] },
  },
  {
    id: 'behaviour-time-one-morning', why: 'rule (a): one reading before noon and the rest after; the medians alone would pass',
    input: timed(['11:00:00', '13:00:00', '13:00:00', '13:00:00', '13:00:00'], Array(5).fill('13:00:00')), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'behaviour-time-noon-is-afternoon', why: 'rule (a): 12:00:00 is at or after noon, with 13:00:00',
    input: timed(['12:00:00', '13:00:00', '13:00:00', '13:00:00', '13:00:00'], Array(5).fill('13:00:00')), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'behaviour-time-medians-apart', why: 'rule (b2): all afternoon, but 13:00 before and 17:00 after',
    input: timed(Array(5).fill('13:00:00'), Array(5).fill('17:00:00')), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'behaviour-time-one-morning-after', why: 'rule (a) reads both phases: all afternoon before, one morning reading after',
    input: timed(Array(5).fill('13:00:00'), ['11:00:00', '13:00:00', '13:00:00', '13:00:00', '13:00:00']), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'behaviour-time-after-median-outside', why: 'rule (b2) both ways: the before median 15:00 is inside 13:00 to 17:00, but the after median 17:00 is outside 15:00 to 15:00',
    input: timed(Array(5).fill('15:00:00'), ['13:00:00', '14:00:00', '17:00:00', '17:00:00', '17:00:00']), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'behaviour-time-median-on-edge', why: 'rule (b2) is inclusive: the after median 15:00 is inside 13:00 to 17:00, and the before median 15:00 is on the after range',
    input: timed(['13:00:00', '14:00:00', '15:00:00', '16:00:00', '17:00:00'], Array(5).fill('15:00:00')), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'behaviour-time-median-one-way', why: 'rule (b2) both ways: the after median is inside the before range, but the before median 13:00 is outside 17:00 to 17:00',
    input: timed(['13:00:00', '13:00:00', '13:00:00', '13:00:00', '17:00:00'], Array(5).fill('17:00:00')), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'behaviour-time-outside-phases', why: 'a morning reading on a session day is in neither phase, so TIMING-4 does not see it',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(11, 15), 20, ...range(23, 27)], () => ['c1'], (day) => (day === 20 ? '09:00:00' : '17:30:00')) }),
    rules: STRICT, want: { e1: [] },
  },
  {
    id: 'decrease', why: 'a behaviour better when it shows less: the change is turned round',
    input: base({ target: target({ kind: 'behaviour', better: 'decrease' }), readings: behaviour([...range(11, 15), ...range(23, 27)], () => ['c1']) }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: -0.05 } },
  },
  {
    id: 'lighter-late-accept', why: 'lighter: readings before the accept day count; strict would leave two',
    input: base({ readings: energy([...range(5, 9), 18, 19, ...range(23, 27)]), executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: [5, 6, 7, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-day-whole-left-out', why: 'lighter, N of 1: the last reading up to day 9 is one of two on day 9, so the whole day goes and nothing is split',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(4, 9), 9, ...range(23, 27)], () => ['c1']),
      executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(1), want: { e1: [] }, phases: { e1: { before: range(4, 8), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-day-whole-too-few', why: 'lighter, N of 1: the whole of day 9 goes, which leaves four before',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(5, 9), 9, ...range(23, 27)], () => ['c1']),
      executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(1), want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-recorded-after-first-session', why: 'lighter: hand-picked work recorded after its first session leaves out the last N before that session, so recording late gains nothing',
    input: base({ target: target({ askDays: [] }), readings: energy([...range(5, 9), ...range(23, 27)]), executions: [work({ acceptance: null, recordedDay: D(25) })] }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-recorded-before-first-session', why: 'the same record with the option recorded the day after the chosen day',
    input: base({ target: target({ askDays: [] }), readings: energy([...range(5, 9), ...range(23, 27)]), executions: [work({ acceptance: null, recordedDay: D(10) })] }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-earlier-not-delivered', why: 'other work never delivered, started on day 2, while this one has no known start: the order is not known, and on a gap the first option leaves out only the trigger days, so the second option\'s last N go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', startDay: D(2), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-earlier-not-delivered-no-day', why: 'an option never delivered, with no start day stored, recorded before the first session, may have come first, so on a gap the second option\'s last N go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: D(2), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-earlier-no-day-at-all', why: 'other work with no day of any kind may have come first, so on a gap the second option\'s last N go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: null, sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-later-not-delivered-no-day', why: 'the same recorded after the first session: every execution was started (startExecution), on a day this one does not store, and a record dates nothing, so the order is not known and the second option\'s last two go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: D(30), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-later-not-delivered-accepted-after', why: 'the same accepted on day 21, after the first session: the work began on that day or later (7.2), so this is the first option, and only the trigger day goes',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: { option: B, day: D(21) }, adherence: 'not_delivered', recordedDay: D(30), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-gap-contradicted-start-may-begin', why: 'a rule gap, with other work never delivered whose start day 5 comes before its acceptance on day 25: the start is not known, but day 5 is still a day it may have begun, so the order is not known and the second option\'s last two go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(4), firingSideDays: 1 }, chosenDay: null, askDays: [D(9)] }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)], [3, 3, 1, 1, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work(), work({ id: 'other', option: B, acceptance: { option: B, day: D(25) }, adherence: 'not_delivered', startDay: D(5), recordedDay: D(25), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earlier-start-before-its-acceptance', why: 'other work started on day 5 but accepted on day 12: starting is later than accepting (7.2), so the start is not known and it may have begun after this one\'s start on day 10; both sets go, so the low on days 15 and 16 goes',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(10) }), work({ id: 'other', option: B, acceptance: { option: B, day: D(12) }, adherence: 'not_delivered', startDay: D(5), recordedDay: D(12), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [13, 14, 17, 18, 19], after: range(23, 27), sessions: 2, change: 1 } },
  },
  {
    id: 'lighter-earlier-delivered-start-before-its-acceptance', why: 'the same with delivered work started on day 2, accepted on day 4, with sessions on days 6 and 7, and this one started on day 3: it surely began only by day 6, so the order is not known and both sets go',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(3) }), work({ id: 'other', option: B, acceptance: { option: B, day: D(4) }, startDay: D(2), recordedDay: D(4), sessionDays: [D(6), D(7)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NO_START_DAY'] },
    phases: { e1: { before: [13, 14, 17, 18, 19], after: range(23, 27), sessions: 2, change: 1 } },
  },
  {
    id: 'lighter-earlier-start-before-acceptance-of-other-option', why: 'delivered work recording B, started on day 5, that came from an acceptance of C on day 12: the acceptance bounds the start whatever option was recorded, so the start is not known; both sets go, and its sessions on day 40 put it in the span',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(10) }), work({ id: 'other', option: B, acceptance: { option: C, day: D(12) }, startDay: D(5), recordedDay: D(12), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: [13, 14, 17, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earlier-start-on-its-acceptance-day', why: 'delivered work started on day 8, the day it was accepted: starting on the day of accepting is not before it, so its start is known, it came first, and this is a second option, keeping days 15 to 19',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(10) }), work({ id: 'other', option: B, acceptance: { option: B, day: D(8) }, startDay: D(8), recordedDay: D(8), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: range(15, 19), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-no-start-acceptance-after-earlier-work', why: 'hand-picked work with no start day, accepted on day 12, and delivered work that began on day 3: this work needs a known start to be a second option, so both sets go, the last two up to the ask on day 16 and up to its recorded day 13',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(12), D(16)] }),
      readings: energy([...range(5, 19), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [
        work({ option: A, acceptance: { option: B, day: D(12) }, recordedDay: D(13), startDay: null }),
        work({ id: 'other', option: C, acceptance: null, startDay: D(3), recordedDay: D(4), sessionDays: [D(3), D(4)] }),
      ],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [11, 14, 17, 18, 19], after: range(23, 27), sessions: 2, change: 0.6 } },
  },
  {
    id: 'lighter-other-work-began-after-known-start', why: 'other work started on day 5, after this one\'s known start on day 3, though before its first session on day 30: this one surely came first, so only the first option\'s set goes, the last two up to the ask on day 26',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(26)] }), readings: energy([...range(12, 15), ...range(24, 26), ...range(31, 35)], [3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(15), sessionDays: [D(30)] }), work({ id: 'other', option: B, acceptance: null, startDay: D(5), recordedDay: D(5), sessionDays: [D(6), D(7)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [12, 13, 14, 15, 24], after: range(31, 35), sessions: 1, change: 0.8 } },
  },
  {
    id: 'lighter-other-work-accepted-after-known-start', why: 'other work with no start day, accepted on day 5, after this one\'s known start on day 3: it began no earlier than day 5, so this one surely came first, and only the first option\'s set goes',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(26)] }), readings: energy([...range(12, 15), ...range(24, 26), ...range(31, 35)], [3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(15), sessionDays: [D(30)] }), work({ id: 'other', option: B, acceptance: { option: B, day: D(5) }, startDay: null, recordedDay: D(5), sessionDays: [D(6), D(7)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [12, 13, 14, 15, 24], after: range(31, 35), sessions: 1, change: 0.8 } },
  },
  {
    id: 'lighter-other-work-held-on-its-acceptance-day', why: 'the same, with the other work also held on day 5, its acceptance day: it began after its acceptance (7.2) whichever came first that day, so still after this one\'s known start on day 3',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(26)] }), readings: energy([...range(12, 15), ...range(24, 26), ...range(31, 35)], [3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(15), sessionDays: [D(30)] }), work({ id: 'other', option: B, acceptance: { option: B, day: D(5) }, startDay: null, recordedDay: D(5), sessionDays: [D(5), D(7)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [12, 13, 14, 15, 24], after: range(31, 35), sessions: 1, change: 0.8 } },
  },
  {
    id: 'lighter-other-work-started-on-known-start-day', why: 'other work started on day 3, this one\'s known start day: which came first is not known, so the readings either set would leave out all go, the low point of days 14 and 15 with them, and too few are left',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(26)] }), readings: energy([...range(12, 15), ...range(24, 26), ...range(31, 35)], [3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(15), sessionDays: [D(30)] }), work({ id: 'other', option: B, acceptance: null, startDay: D(3), recordedDay: D(3), sessionDays: [D(6), D(7)] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [12, 13, 24], after: range(31, 35), sessions: 1 } },
  },
  {
    id: 'lighter-other-work-accepted-on-known-start-day', why: 'other work with no start day, accepted on day 3, this one\'s known start day: it may have begun that day, so which came first is not known, and too few are left',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(2), D(26)] }), readings: energy([...range(12, 15), ...range(24, 26), ...range(31, 35)], [3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(3), recordedDay: D(15), sessionDays: [D(30)] }), work({ id: 'other', option: B, acceptance: { option: B, day: D(3) }, startDay: null, recordedDay: D(3), sessionDays: [D(6), D(7)] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [12, 13, 24], after: range(31, 35), sessions: 1 } },
  },
  {
    id: 'lighter-unknown-work-recorded-earlier', why: 'work of unknown delivery with no days at all, recorded on day 5, before this one\'s start on day 10: a record dates nothing, so it is not surely first; both sets go, and it cannot be placed',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(10) }), work({ id: 'other', option: B, acceptance: null, adherence: 'unknown', startDay: null, recordedDay: D(5), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [13, 14, 17, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earlier-and-later-work', why: 'delivered work started on day 5, before this one\'s start on day 10, and more started on day 40: the earlier one alone makes this a second option, which keeps days 15 to 19',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [
        work({ acceptance: null, startDay: D(10) }),
        work({ id: 'before', option: B, acceptance: null, startDay: D(5), recordedDay: D(5), sessionDays: [D(6)] }),
        work({ id: 'after', option: B, acceptance: null, startDay: D(40), recordedDay: D(40), sessionDays: [D(41)] }),
      ],
    }),
    rules: lighter(2), want: { e1: [], before: ['TOO_FEW_BEFORE'], after: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: range(15, 19), after: range(23, 27), sessions: 2, change: 1.8 } },
  },
  {
    id: 'lighter-earlier-unknown-delivery-with-session', why: 'other work of unknown delivery, started on day 5, with a session stored on day 6: a stored session was held ("a planned session that did not happen has no day"), so it surely began before this one\'s start on day 10, and this is a second option, keeping days 15 to 19',
    input: base({
      target: target({ chosenDay: D(9), askDays: [D(9), D(16)] }), readings: energy([...range(11, 19), ...range(23, 27)], [3, 3, 3, 3, 1, 1, 3, 3, 3, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null, startDay: D(10) }), work({ id: 'other', option: B, acceptance: null, adherence: 'unknown', startDay: D(5), recordedDay: D(5), sessionDays: [D(6)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NOT_DELIVERED', 'TOO_FEW_BEFORE'] },
    phases: { e1: { before: range(15, 19), after: range(23, 27), sessions: 2, change: 1.8 } },
  },
  {
    id: 'lighter-unplaced-unknown-work', why: 'unplaced work of unknown delivery may have come first: on a gap the second option\'s last N go, and before is short',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'unknown', recordedDay: null, sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-dated-unplaced-hand-picked', why: 'the same unplaced work recorded on day 2: a record\'s day does not make work earlier, so both sets still go',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null }), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: D(2), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-dated-unplaced-own-start', why: 'the same unplaced work recorded on day 2, beside this work started on day 20: a record\'s day still does not make the other work earlier, so both sets go',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: D(2), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-accepted-before-recorded-after', why: 'unplaced work accepted on day 5 and recorded on day 30: its earliest day is before the first session, so it may have come first',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: { option: B, day: D(5) }, adherence: 'not_delivered', recordedDay: D(30), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-accepted-on-first-session-day', why: 'unplaced work accepted on day 20, the first session day, and recorded on day 30: a record on that day may have come first, so both sets go',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: { option: B, day: D(20) }, adherence: 'not_delivered', recordedDay: D(30), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-ask-on-first-session-day', why: 'lighter: an ask on day 20, the first session day, may have come after that session, so the last two up to it go, and so do the last two up to the ask before it on day 15, where the low is',
    input: base({
      target: target({ chosenDay: D(15), askDays: [D(15), D(20)] }), readings: energy([...range(8, 19), ...range(23, 27)], [3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: { option: A, day: D(15) }, recordedDay: D(20), sessionDays: [D(20), D(22)] })],
    }),
    rules: lighter(2), want: { e1: [] },
    phases: { e1: { before: [11, 12, 13, 16, 17], after: range(23, 27), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-chosen-on-first-session-day-hand-picked', why: 'lighter: the target chosen on day 20, the first session day, and hand-picked work recorded on day 15: the choice may have come after the session, so the last two up to day 15 go too',
    input: base({
      target: target({ chosenDay: D(20), askDays: [] }), readings: energy([...range(8, 19), ...range(23, 27)], [3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, recordedDay: D(15), sessionDays: [D(20), D(22)] })],
    }),
    rules: lighter(2), want: { e1: [] },
    phases: { e1: { before: [11, 12, 13, 16, 17], after: range(23, 27), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-second-option-ask-on-first-session-day', why: 'lighter: a second option chosen through options, with asks on day 15 and on day 20, its first session day: the later one may have come after that session, so the last two up to each go',
    input: base({
      target: target({ chosenDay: D(15), askDays: [D(15), D(20)] }), readings: energy([...range(8, 19), ...range(23, 27)], [3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [
        work({ acceptance: { option: A, day: D(15) }, startDay: D(20), recordedDay: D(20), sessionDays: [D(20), D(22)] }),
        work({ id: 'other', option: B, acceptance: null, startDay: D(3), recordedDay: D(3), sessionDays: [D(3), D(4)] }),
      ],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [11, 12, 13, 16, 17], after: range(23, 27), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-gap-second-option-ask-on-first-session-day', why: 'the same on a rule gap: the second option\'s ask on day 20, its first session day, counts both ways there too',
    input: base({
      target: target({ trigger: { evaluationDay: D(5), firingSideDays: 1 }, chosenDay: null, askDays: [D(15), D(20)] }),
      readings: energy([...range(8, 19), ...range(23, 27)], [3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [
        work({ acceptance: { option: A, day: D(15) }, startDay: D(20), recordedDay: D(20), sessionDays: [D(20), D(22)] }),
        work({ id: 'other', option: B, acceptance: null, startDay: D(3), recordedDay: D(3), sessionDays: [D(3), D(4)] }),
      ],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [11, 12, 13, 16, 17], after: range(23, 27), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-only-ask-on-first-session-day', why: 'lighter: the target chosen, and the only ask, on day 20, the first session day: if they came after that session, there was no ask before it, so there is no day to count from',
    input: base({
      target: target({ chosenDay: D(20), askDays: [D(20)] }), readings: energy([...range(8, 19), ...range(23, 27)], [3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: { option: A, day: D(20) }, recordedDay: D(20), sessionDays: [D(20), D(22)] })],
    }),
    rules: lighter(2), want: { e1: ['NO_START_DAY'] },
  },
  {
    id: 'lighter-chosen-after-sessions-hand-picked', why: 'lighter, N of 2: the target chosen and asked about on day 50, after this hand-picked work, does not move its anchor from the recorded day 10, so the low point of days 9 and 10 stays out of before',
    input: base({
      target: target({ chosenDay: D(50), askDays: [D(50)] }),
      readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 1, 1, 4, 4, 4, 4, 4, 4, 4, 4, 4]),
      executions: [work({ acceptance: null })],
    }),
    rules: lighter(2), want: { e1: [] },
    phases: { e1: { before: [8, 11, 12, 13, 14], after: range(23, 27), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-chosen-after-sessions-through-options', why: 'lighter, N of 2, chosen through options: a chosen day of 30 is after the first session, so only the last two up to the ask on day 9 go',
    input: base({
      target: target({ chosenDay: D(30), askDays: [D(9)] }),
      readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
    }),
    rules: lighter(2), want: { e1: [] },
    phases: { e1: { before: range(10, 14), after: range(23, 27), sessions: 2, change: 0.2 } },
  },
  {
    id: 'lighter-last-n-stops-before-sessions', why: 'lighter, N of 2, hand-picked work recorded on day 25: the last two counted stop before the first session, so a reading on day 20 is not one of them',
    input: base({ target: target({ askDays: [] }), readings: energy([...range(5, 14), 20, ...range(23, 27)]), executions: [work({ acceptance: null, recordedDay: D(25) })] }),
    rules: lighter(2), want: { e1: [] },
    phases: { e1: { before: range(8, 12), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-own-start-day-first', why: 'this work started on day 5, before the other work\'s session on day 6, so the order is not known and both sets go: the low point of days 13 and 14, before the ask, is not in before',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }),
      readings: energy([...range(7, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [
        work({ acceptance: null, recordedDay: D(4), startDay: D(5) }),
        work({ id: 'other', option: B, acceptance: null, recordedDay: D(6), sessionDays: [D(6)] }),
      ],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: range(8, 12), after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-start-day-earlier-hand-picked', why: 'work never delivered, started on day 3, before this one\'s start on day 20: a plan never delivered may have been no first option, so the order is not known and both sets go, the last two up to the ask on day 14 and up to the recorded day 10',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', startDay: D(3), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-start-day-earlier-hand-picked-planned-option', why: 'the same with the never-delivered work issued from "Show options": option B, accepted on day 2 and started on day 3. An option and its acceptance do not make it delivered, so the order is still not known and both sets go',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: { option: B, day: D(2) }, adherence: 'not_delivered', startDay: D(3), recordedDay: D(3), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-start-day-earlier-hand-picked-delivered', why: 'the same with the other work delivered, a session on day 4: it surely came first, so this hand-picked work is a second option: the last two up to its recorded day 10 go, and the readings at the ask on day 14 stay (4.4)',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: null, startDay: D(3), recordedDay: D(3), sessionDays: [D(4)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [8, 11, 12, 13, 14], after: range(23, 27), sessions: 2, change: 0.2 } },
  },
  {
    id: 'lighter-earliest-day-hand-picked', why: 'other work with sessions on days 3 and 30 began by day 3, before this one\'s start on day 20, so this is a second option, though the work runs through the span',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(3), D(30)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_IN_SPAN'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] },
    phases: { e1: { before: [8, 11, 12, 13, 14], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-unsure-both-sets', why: 'this work started on day 5 and the other on day 6, before the first session: the last two up to the ask on day 14 and up to the recorded day 10 all go',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(7, 14), ...range(23, 27)]),
      executions: [
        work({ acceptance: null, recordedDay: D(10), startDay: D(5) }),
        work({ id: 'other', option: B, acceptance: null, recordedDay: D(6), sessionDays: [D(6)] }),
      ],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-own-start-unknown', why: 'this work has no start day, so it may have begun before the other work started on day 4: the order is not known, and the last two up to the ask on day 14 and up to the recorded day 10 all go',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null }), work({ id: 'other', option: B, acceptance: null, adherence: 'not_delivered', startDay: D(4), recordedDay: D(4), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-own-start-after-own-session', why: 'this work\'s start day 25 comes after its first session on day 20, so it dates nothing: as with no start day, the order with the work started on day 4 is not known, and both sets go',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(25) }), work({ id: 'other', option: B, acceptance: null, adherence: 'not_delivered', startDay: D(4), recordedDay: D(4), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-own-start-after-own-session-delivered-other', why: 'the same with the other work delivered, started on day 3 with a session on day 4: it began before day 25, but this work\'s start day dates nothing, so the order is still not known and both sets go',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(25) }), work({ id: 'other', option: B, acceptance: null, startDay: D(3), recordedDay: D(3), sessionDays: [D(4)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-later-work-no-start-day', why: 'later work with no start day, recorded on day 4, may have begun before this one\'s start on day 20: both sets go, and as it may fall in the span it removes this one',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: null, recordedDay: D(4), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-later-work-recorded-in-span', why: 'the same work recorded on day 25: a record dates nothing, so the order is still not known and both sets go; and it may fall in the span',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: null, recordedDay: D(25), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-later-work-recorded-after-span', why: 'the same work recorded on day 30, after the span: a record can be written after the sessions it records, so it dates nothing; both sets go, and it may fall in the span',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: null, recordedDay: D(30), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-later-work-start-after-its-session', why: 'the same work with a session on day 40 and a start day of 45: a session came first, so the start day dates nothing; the order is not known and both sets go, and it may fall in the span',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null, startDay: D(20) }), work({ id: 'other', option: B, acceptance: null, startDay: D(45), recordedDay: D(30), sessionDays: [D(40)] })],
    }),
    rules: lighter(2), want: { e1: ['OTHER_WORK_NOT_PLACED'], other: ['TOO_FEW_AFTER'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earlier-sessions-no-start-day', why: 'this work has no start day; other work with no start day held sessions on days 3 and 4, recorded on day 21: it began before this one\'s first session, so the order is not known and both sets go',
    input: base({
      target: target({ chosenDay: D(2), askDays: [D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null }), work({ id: 'other', option: B, acceptance: null, recordedDay: D(21), sessionDays: [D(3), D(4)] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-last-n-past-the-first-reading', why: 'lighter, N of 3, with only two readings up to the ask on day 7: both go, so before is short',
    input: base({
      target: target({ chosenDay: D(7), askDays: [D(7)] }), readings: energy([6, 7, ...range(12, 15), ...range(23, 27)]),
      executions: [work({ recordedDay: D(16), acceptance: { option: A, day: D(16) } })],
    }),
    rules: lighter(3), want: { e1: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: range(12, 15), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-unsure-no-ask', why: 'chosen through options with no ask, beside unplaced work: as a possible second option it has no ask to count from',
    input: base({
      target: target({ askDays: [] }), readings: energy([...range(5, 14), ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: null, sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['NO_START_DAY'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-unplaced-hand-picked', why: 'hand-picked, with unplaced work beside it: the last two up to the ask on day 14 and the last two up to the recorded day 10 all go, so the low point of days 13 and 14 is not in before',
    input: base({
      target: target({ askDays: [D(9), D(14)] }), readings: energy([...range(5, 14), ...range(23, 27)], [4, 4, 4, 4, 4, 4, 4, 4, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ acceptance: null }), work({ id: 'other', option: null, acceptance: null, adherence: 'not_delivered', recordedDay: null, sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: [], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 8, 11, 12], after: range(23, 27), sessions: 2, change: -1 } },
  },
  {
    id: 'lighter-other-starts-on-first-session-day', why: 'other work starting on day 20, the first session day of this work, which has no start day and so began on a day not known up to then: which came first is not known, so both sets go, the trigger day and the last two up to the ask on day 9, and too few are left',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'unknown', startDay: D(20), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
    phases: { e1: { before: [6, 7, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earliest-placed-day', why: 'other work with sessions on days 3 and 25 began on day 3, before this one\'s first session, and this one has no known start: the order is not known, so on a gap the second option\'s last N go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, sessionDays: [D(3), D(25)] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] },
  },
  {
    id: 'lighter-day-three-readings', why: 'lighter, N of 1: day 9 has three readings, and the whole day goes',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(4, 9), 9, 9, ...range(23, 27)], () => ['c1']),
      executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(1), want: { e1: [] }, phases: { e1: { before: range(4, 8), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-ask-anchors-first-option', why: 'lighter, N of 2, a first option: the last two up to the ask on day 13 go, not those up to the chosen day',
    input: base({ target: target({ askDays: [D(9), D(13)] }), readings: energy([...range(5, 14), ...range(23, 27)]), executions: [work({ sessionDays: [D(15), D(17)] })] }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: [8, 9, 10, 11, 14], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-hand-picked-anchors-first-option', why: 'lighter, N of 2, hand-picked and recorded on day 12: the last two up to day 12 go',
    input: base({ readings: energy([...range(5, 14), ...range(23, 27)]), executions: [work({ acceptance: null, recordedDay: D(12), sessionDays: [D(15), D(17)] })] }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: [8, 9, 10, 13, 14], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-options-ignore-recorded-day', why: 'the same chosen through options, recorded on day 12: the recorded day is not read, so the last two up to the ask on day 9 go',
    input: base({ readings: energy([...range(5, 14), ...range(23, 27)]), executions: [work({ recordedDay: D(12), sessionDays: [D(15), D(17)] })] }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: [10, 11, 12, 13, 14], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'lighter-earlier-start-day-only', why: 'other work placed only by its start day on day 2 may have begun first, so the order is not known, and on a gap the second option\'s last N up to the ask go too',
    input: base({
      target: target({ trigger: { evaluationDay: D(9), firingSideDays: 1 } }), readings: energy([6, 7, 8, 9, 11, 12, ...range(23, 27)]),
      executions: [work(), work({ id: 'other', option: null, acceptance: null, adherence: 'unknown', recordedDay: D(30), startDay: D(2), sessionDays: [] })],
    }),
    rules: lighter(2), want: { e1: ['TOO_FEW_BEFORE'], other: ['OPTION_NOT_RECORDED', 'NOT_DELIVERED', 'NO_SESSION_DAYS'] },
  },
  {
    id: 'lighter-accept-day-not-counted', why: 'lighter: the five readings between the chosen day and the accept day, the accept day included, all count',
    input: base({ readings: energy([...range(12, 16), ...range(23, 27)]), executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(2), want: { e1: [] },
  },
  {
    id: 'strict-late-accept', why: 'the same record under strict',
    input: base({ readings: energy([...range(5, 9), 18, 19, ...range(23, 27)]), executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-n-edge', why: 'with N of 3 the last three up to the chosen day go, and four remain',
    input: base({ readings: energy([...range(5, 9), 18, 19, ...range(23, 27)]), executions: [work({ acceptance: { option: A, day: D(16) } })] }),
    rules: lighter(3), want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-n-zero', why: 'N of 0 leaves nothing out',
    input: base({ readings: energy([...range(6, 9), 19, ...range(23, 27)]) }), rules: lighter(0), want: { e1: [] },
  },
  {
    id: 'lighter-gap-first-option', why: 'a gap\'s first option leaves out only the days that raised it, not the last N',
    input: base({ target: target({ trigger: { evaluationDay: D(9), firingSideDays: 2 } }), readings: energy([...range(5, 12), ...range(23, 27)]) }),
    rules: lighter(4), want: { e1: [] },
  },
  {
    id: 'lighter-gap-first-option-trigger', why: 'its trigger days are still left out',
    input: base({ target: target({ trigger: { evaluationDay: D(9), firingSideDays: 4 } }), readings: energy([...range(5, 12), ...range(23, 27)]) }),
    rules: lighter(4), want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'lighter-gap-second-option', why: 'a gap\'s second option uses the last N up to its latest ask',
    input: {
      target: target({ trigger: { evaluationDay: D(2), firingSideDays: 1 }, askDays: [D(1), D(40)] }),
      readings: energy([...range(3, 7), ...range(12, 16), ...range(35, 41), ...range(46, 50)]),
      executions: [
        work({ recordedDay: D(1), acceptance: { option: A, day: D(1) }, sessionDays: [D(10)] }),
        work({ id: 'e2', option: B, recordedDay: D(42), acceptance: { option: B, day: D(42) }, sessionDays: [D(44)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: lighter(2), want: { e1: [], e2: [] },
  },
  {
    id: 'lighter-gap-second-option-reaches-back', why: 'with N of 3 the second option reaches back to day 16, the first option\'s last reading after: neither may use it',
    input: {
      target: target({ trigger: { evaluationDay: D(2), firingSideDays: 1 }, askDays: [D(1), D(40)] }),
      readings: energy([...range(3, 7), ...range(12, 16), ...range(35, 41), ...range(46, 50)]),
      executions: [
        work({ recordedDay: D(1), acceptance: { option: A, day: D(1) }, sessionDays: [D(10)] }),
        work({ id: 'e2', option: B, recordedDay: D(42), acceptance: { option: B, day: D(42) }, sessionDays: [D(44)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: lighter(3), want: { e1: ['READING_SHARED'], e2: ['READING_SHARED'] },
  },
  {
    id: 'lighter-second-hand-picked', why: 'hand-picked second work uses the last N up to the day it was recorded, not its later ask',
    input: {
      target: target({ askDays: [D(9), D(41)] }),
      readings: energy([...range(11, 15), ...range(23, 27), ...range(34, 43), ...range(46, 50)]),
      executions: [
        work(),
        work({ id: 'e2', option: B, recordedDay: D(40), acceptance: null, startDay: D(44), sessionDays: [D(44)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: lighter(2), want: { e1: [], e2: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2 }, e2: { before: [37, 38, 41, 42, 43], after: range(46, 50), sessions: 1 } },
  },
  {
    id: 'lighter-second-no-ask', why: 'second work chosen through options with no ask before its first session has no day to count from',
    input: {
      target: target({ askDays: [D(50)] }),
      readings: energy([...range(11, 15), ...range(23, 27), ...range(34, 40), ...range(46, 50)]),
      executions: [
        work({ acceptance: { option: A, day: D(10) } }),
        work({ id: 'e2', option: B, recordedDay: D(40), acceptance: { option: B, day: D(40) }, sessionDays: [D(44)] }),
      ],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: lighter(2), want: { e1: [], e2: ['NO_START_DAY'] },
  },
  { id: 'no-direction', why: 'no stored direction: nothing is read', input: base({ target: target({ better: null }) }), rules: STRICT, want: { target: ['NO_DIRECTION'] } },
  {
    id: 'direction-unknown', why: 'a direction that is neither increase nor decrease is no direction: nothing is read',
    input: base({ target: target({ better: 'up' as 'increase' }) }), rules: STRICT, want: { target: ['NO_DIRECTION'] },
  },
  { id: 'bad-chosen-day', why: 'not a calendar day', input: base({ target: target({ chosenDay: '2026-02-30' }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'input-null', why: 'no input at all', input: null as unknown as EpisodeInput, rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  {
    id: 'target-kind-unknown', why: 'a target kind that is neither energy nor behaviour',
    input: base({ target: target({ kind: 'strength' as never }), readings: behaviour(PHASES, () => ['c1']) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] },
  },
  { id: 'ask-days-not-a-list', why: 'ask days that are not a list', input: base({ target: target({ askDays: null as never }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'adherence-unknown', why: 'an adherence value that is not one of the stored ones', input: base({ executions: [work({ adherence: 'done' as never })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'execution-id-blank', why: 'an execution id that is blank', input: base({ executions: [work({ id: '' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'option-kind-blank', why: 'an option kind that is blank',
    input: base({ executions: [work({ option: { ...A, kind: ' ' as never } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'option-lineage-blank', why: 'an option lineage that is blank',
    input: base({ executions: [work({ option: { ...A, lineage: '  ' } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'option-version-not-whole', why: 'a version of 1.5',
    input: base({ executions: [work({ option: { ...A, version: 1.5 } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'accept-option-version-zero', why: 'an accepted option of version 0',
    input: base({ executions: [work({ acceptance: { option: { ...A, version: 0 }, day: D(10) } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'energy-zero', why: 'energy is 1 to 5, so 0 cannot be read', input: base({ readings: energy([11, 12], [3, 0]) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  {
    id: 'bad-trigger', why: 'a trigger of no days',
    input: base({ target: target({ trigger: { evaluationDay: D(16), firingSideDays: 0 } }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] },
  },
  { id: 'energy-out-of-scale', why: 'energy is 1 to 5', input: base({ readings: energy([11, 12], [3, 6]) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  { id: 'energy-not-whole', why: 'energy is a whole number', input: base({ readings: energy([11, 12], [3, 2.5]) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  {
    id: 'behaviour-time-minutes-unreadable', why: 'minute 60 is not a clock time',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12], () => ['c1'], (day) => (day === 12 ? '17:60:00' : '17:30:00')) }),
    rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'behaviour-time-seconds-unreadable', why: 'second 60 is not a clock time',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12], () => ['c1'], (day) => (day === 12 ? '17:30:60' : '17:30:00')) }),
    rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'behaviour-time-unreadable', why: 'a time that is not a gym clock time',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12], () => ['c1'], (day) => (day === 12 ? '24:00:00' : '17:30:00')) }),
    rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'behaviour-share-over-one', why: 'a share is 0 to 1',
    input: base({ target: target({ kind: 'behaviour' }), readings: [{ day: D(11), value: 1.2, observers: ['c1'] }] }), rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  { id: 'readings-out-of-order', why: 'oldest first', input: base({ readings: energy([12, 11]) }), rules: STRICT, want: { target: ['READINGS_OUT_OF_ORDER'] } },
  { id: 'energy-two-one-day', why: 'one check-in a gym day', input: base({ readings: energy([11, 11]) }), rules: STRICT, want: { target: ['READINGS_OUT_OF_ORDER'] } },
  { id: 'duplicate-execution', why: 'two executions with one id', input: base({ executions: [work(), work()] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'bad-session-day', why: 'a session day that is not a day',
    input: base({ executions: [work({ sessionDays: ['2026-04-31'] })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'bad-start-day', why: 'a start day that is not a day', input: base({ executions: [work({ startDay: '2026-04-31' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'bad-recorded-day', why: 'a recorded day that is not a day', input: base({ executions: [work({ recordedDay: 'day 10' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'bad-accept-day', why: 'an accept day that is not a day',
    input: base({ executions: [work({ acceptance: { option: A, day: '2026-02-30' } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'confounded-missing', why: 'whether other work confounds it is not recorded',
    input: base({ executions: [work({ confounded: undefined as unknown as boolean })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'trigger-missing', why: 'whether a rule gap raised the target is not recorded',
    input: base({ target: target({ trigger: undefined as unknown as null }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] },
  },
  {
    id: 'chosen-day-missing', why: 'the day the target was chosen is not recorded, which is not the same as none',
    input: base({ target: target({ chosenDay: undefined as unknown as null }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] },
  },
  {
    id: 'observers-missing', why: 'a reading with no record of who observed it, which is not the same as none recorded',
    input: base({ readings: BASE_READINGS.map((r, i) => (i === 0 ? { ...r, observers: undefined as unknown as null } : r)) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'energy-time-not-clock', why: 'a time that is not a gym clock time makes the readings unreadable, on energy too, though energy never reads it',
    input: base({ readings: BASE_READINGS.map((r, i) => (i === 0 ? { ...r, times: ['9:00'] } : r)) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'start-day-missing', why: 'whether the work stores a start is not recorded',
    input: base({ executions: [work({ startDay: undefined as unknown as null })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'option-missing', why: 'whether the work records an option is not recorded',
    input: base({ executions: [work({ option: undefined as unknown as null })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'recorded-day-missing', why: 'hand-picked work whose recorded day is missing: its anchor would be no day at all',
    input: base({ target: target({ chosenDay: null, askDays: [] }), executions: [work({ acceptance: null, recordedDay: undefined as unknown as null })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'acceptance-missing', why: 'whether the work came from an acceptance is not recorded',
    input: base({ executions: [work({ acceptance: undefined as unknown as null })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  {
    id: 'demand-level-missing', why: 'a recorded option with no demand level field, which is not the same as none',
    input: base({ executions: [work({ option: { ...A, demandLevel: undefined as unknown as null } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'version-zero', why: 'versions start at 1', input: base({ executions: [work({ option: { ...A, version: 0 } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'demand-level-blank', why: 'a demand level of blanks names none',
    input: base({ executions: [work({ option: { ...A, demandLevel: '  ' } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'execution-null', why: 'an execution that is not a record', input: base({ executions: [null as unknown as EpisodeExecution] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'executions-not-a-list', why: 'the executions are not a list',
    input: base({ executions: null as unknown as EpisodeExecution[] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] },
  },
  { id: 'bad-ask-day', why: 'an ask day that is not a day', input: base({ target: target({ askDays: [D(9), '2026-13-01'] }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  {
    id: 'bad-evaluation-day', why: 'a trigger whose day is not a day',
    input: base({ target: target({ trigger: { evaluationDay: 'soon', firingSideDays: 1 } }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] },
  },
  { id: 'target-null', why: 'no target record', input: base({ target: null as unknown as EpisodeTarget }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  {
    id: 'behaviour-share-below-zero', why: 'a share is 0 to 1',
    input: base({ target: target({ kind: 'behaviour' }), readings: [{ day: D(11), value: -0.5, observers: ['c1'] }] }), rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'observer-not-text', why: 'a coach is named by text',
    input: base({ target: target({ kind: 'behaviour' }), readings: [{ day: D(11), value: 0.5, observers: [3 as unknown as string] }] }), rules: STRICT,
    want: { target: ['UNREADABLE_READING'] },
  },
  { id: 'reading-null', why: 'a reading that is not a record', input: base({ readings: [null as unknown as EpisodeReading] }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  { id: 'readings-not-a-list', why: 'the readings are not a list', input: base({ readings: null as unknown as EpisodeReading[] }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  { id: 'rules-bad-version', why: 'a rule value is a caller\'s bug', input: base(), rules: { rule2: { version: 'loose' }, afterWithinDays: null } as unknown as EpisodeRules, want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'rules-bad-n', why: 'N is a whole number', input: base(), rules: lighter(1.5), want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'rules-bad-after-limit', why: 'the after-time limit is at least one day', input: base(), rules: { ...STRICT, afterWithinDays: 0 }, want: { throws: 'EPISODE_RULES_INVALID' } },
  // 2c (App Overwatch, #3005 comment 8226857496). Ruling 1: an "after" reading on a day that raised the gap.
  {
    id: 'trigger-in-after-full', why: 'the Claude review\'s input: readings of 4, then 2 on days 23 to 27, which raised a gap on day 27 with five firing days, chosen on day 28 after this hand-picked work. Its "after" is exactly those low readings, so it is unusable (ruling 1)',
    input: base({
      target: target({ chosenDay: D(28), askDays: [D(28)], trigger: { evaluationDay: D(27), firingSideDays: 5 } }),
      readings: energy([...range(11, 15), ...range(23, 27)], [4, 4, 4, 4, 4, 2, 2, 2, 2, 2]), executions: [work({ acceptance: null })],
    }),
    rules: STRICT, want: { e1: ['TRIGGER_IN_AFTER'] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null } },
  },
  {
    id: 'trigger-in-after-full-lighter', why: 'trigger-in-after-full under the lighter rule: unusable for the same reason',
    input: base({
      target: target({ chosenDay: D(28), askDays: [D(28)], trigger: { evaluationDay: D(27), firingSideDays: 5 } }),
      readings: energy([...range(11, 15), ...range(23, 27)], [4, 4, 4, 4, 4, 2, 2, 2, 2, 2]), executions: [work({ acceptance: null })],
    }),
    rules: lighter(3), want: { e1: ['TRIGGER_IN_AFTER'] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null } },
  },
  {
    id: 'trigger-in-after-part', why: 'the gap raised on days 25 to 27, the last three of "after": unusable (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(27), firingSideDays: 3 } }) }), rules: STRICT, want: { e1: ['TRIGGER_IN_AFTER'] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null } },
  },
  {
    id: 'trigger-in-after-one-day', why: 'the gap raised on days 21 to 23, so only day 23, the first of "after", is a firing day: unusable (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(23), firingSideDays: 3 } }) }), rules: STRICT, want: { e1: ['TRIGGER_IN_AFTER'] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null } },
  },
  {
    id: 'trigger-after-ends-before', why: 'the gap raised on days 31 to 35, after the whole "after" (23 to 27): usable (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(35), firingSideDays: 5 } }) }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'trigger-window-ends-after-after', why: 'the gap raised on days 28 to 32, the day after "after" ends on 27: usable, so the window is no longer than the firing days (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(32), firingSideDays: 5 } }) }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  {
    id: 'trigger-window-reaches-after', why: 'the gap raised on days 27 to 31, so day 27, the last of "after", is a firing day: unusable, so the window is no shorter than the firing days (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(31), firingSideDays: 5 } }) }), rules: STRICT, want: { e1: ['TRIGGER_IN_AFTER'] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null } },
  },
  {
    id: 'trigger-in-short-after', why: 'only three readings after the last session, on days 23 to 25, and the gap raised on days 23 to 27: too few, and a firing day in "after" as well (ruling 1)',
    input: base({ target: target({ trigger: { evaluationDay: D(27), firingSideDays: 5 } }), readings: energy([...range(11, 15), ...range(23, 25)]) }),
    rules: STRICT, want: { e1: ['TOO_FEW_AFTER', 'TRIGGER_IN_AFTER'] }, phases: { e1: { before: range(11, 15), after: range(23, 25), sessions: 2 } },
  },
  // Ruling 2: an acceptance dated after the work's own first session.
  {
    id: 'accepted-after-first-session-strict', why: 'the Claude review\'s input: recorded on day 19, sessions on 20 and 22, the same option accepted on day 30. The work is hand-picked, so its anchor is day 19 and nothing is left before day 20 (ruling 2)',
    input: {
      target: target({ chosenDay: D(6), askDays: [D(6)] }),
      readings: energy([...range(5, 19), ...range(23, 27)], [...Array(11).fill(3), 1, 1, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ recordedDay: D(19), acceptance: { option: A, day: D(30) } })],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] }, phases: { e1: { before: [], after: range(23, 27), sessions: 2, chosen: false } },
  },
  {
    id: 'accepted-after-first-session-lighter', why: 'accepted-after-first-session-strict under the lighter rule, N = 4: hand-picked, the last four up to day 19 are left out, so "before" is days 11 to 15 and the change is 0, not +1.6 (ruling 2)',
    input: {
      target: target({ chosenDay: D(6), askDays: [D(6)] }),
      readings: energy([...range(5, 19), ...range(23, 27)], [...Array(11).fill(3), 1, 1, 1, 1, 3, 3, 3, 3, 3]),
      executions: [work({ recordedDay: D(19), acceptance: { option: A, day: D(30) } })],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: lighter(4), want: { e1: [] }, phases: { e1: { before: range(11, 15), after: range(23, 27), sessions: 2, change: 0, chosen: false } },
  },
  {
    id: 'accepted-on-first-session-day-strict', why: 'accepted on day 20, its first session\'s day: read as before, chosen through "Show options", and strict leaves out up to day 20 (ruling 2)',
    input: base({ executions: [work({ acceptance: { option: A, day: D(20) } })] }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
    phases: { e1: { before: [], after: range(23, 27), sessions: 2, chosen: true } },
  },
  {
    id: 'accepted-on-first-session-day-lighter', why: 'recorded on day 10 and accepted on day 20, its first session\'s day, under the lighter rule, N = 3: chosen through "Show options", so the accept day is not counted and the last three up to day 9 (7 to 9) are left out, and "before" is 5, 6, 10, 12 and 13. Hand-picked, it would leave out 8 to 10 instead (ruling 2)',
    input: base({ readings: energy([...range(4, 10), 12, 13, ...range(23, 27)]), executions: [work({ acceptance: { option: A, day: D(20) } })] }),
    rules: lighter(3), want: { e1: [] }, phases: { e1: { before: [5, 6, 10, 12, 13], after: range(23, 27), sessions: 2, change: 0, chosen: true } },
  },
  {
    id: 'accepted-before-first-session-strict', why: 'accepted on day 10, before its first session: chosen through "Show options" (ruling 2)',
    input: base(), rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6, chosen: true } },
  },
  {
    id: 'accepted-before-first-session-lighter', why: 'accepted-before-first-session-strict under the lighter rule, N = 3 (ruling 2)',
    input: base(), rules: lighter(3), want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6, chosen: true } },
  },
  {
    id: 'accepted-after-first-session-now-usable', why: 'recorded on day 10, accepted on day 30 after both sessions: as an acceptance it would leave out everything before them; as hand-picked work its anchor is day 10, and it is usable (ruling 2)',
    input: base({ executions: [work({ acceptance: { option: A, day: D(30) } })] }), rules: STRICT, want: { e1: [] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6, chosen: false } },
  },
  // Finding 1 of the Claude review of #3189 (8226696754): faults a copy could have that the file did not catch.
  {
    id: 'two-others-second-in-span', why: 'two other pieces of work, the first started and held on day 40, after the span, and the second held on day 24: the second is in the span, so reading only the first is not enough',
    input: base({ executions: [work(), work({ id: 'e2', option: B, startDay: D(40), acceptance: null, sessionDays: [D(40)] }), work({ id: 'e3', option: C, acceptance: null, sessionDays: [D(24)] })] }),
    rules: STRICT, want: { e1: ['OTHER_WORK_IN_SPAN'], e2: ['TOO_FEW_AFTER'], e3: ['TOO_FEW_AFTER'] },
  },
  {
    id: 'other-in-span-confounded', why: 'other work with a session on day 24 that the coach called confounded is still other work in the span',
    input: base({ executions: [work(), work({ id: 'e2', option: B, acceptance: null, sessionDays: [D(24)], confounded: true })] }),
    rules: STRICT, want: { e1: ['OTHER_WORK_IN_SPAN'], e2: ['TOO_FEW_AFTER', 'CONFOUNDED'] },
  },
  {
    id: 'other-in-span-unknown-delivery', why: 'other work of unknown delivery with a session stored on day 24 is other work in the span',
    input: base({ executions: [work(), work({ id: 'e2', option: B, adherence: 'unknown', acceptance: null, sessionDays: [D(24)] })] }),
    rules: STRICT, want: { e1: ['OTHER_WORK_IN_SPAN'], e2: ['NOT_DELIVERED', 'TOO_FEW_AFTER'] },
  },
  {
    id: 'asks-stored-out-of-order', why: 'asks stored as days 15 and 9: the latest, 15, is the anchor, whatever the order, so too few are left before day 20',
    input: base({ target: target({ askDays: [D(15), D(9)] }) }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
  },
  {
    id: 'energy-decrease', why: 'energy with "decrease" as the better direction: the change of +1.6 in readings is -1.6',
    input: base({ target: target({ better: 'decrease' }) }), rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: -1.6 } },
  },
  {
    id: 'timing-median-sorted', why: 'times before 18:00, 17:00, 17:50, 17:10, 17:20 and after 17:15, 17:20, 17:20, 17:25, 17:20: each median is 17:20 once sorted, inside the other side\'s range, so it is usable',
    input: timed(['18:00:00', '17:00:00', '17:50:00', '17:10:00', '17:20:00'], ['17:15:00', '17:20:00', '17:20:00', '17:25:00', '17:20:00']),
    rules: STRICT, want: { e1: [] },
  },
  {
    id: 'shares-in-thirds', why: 'shares in thirds: the starting level is 1/3 and the change 1/3, unrounded',
    input: base({
      target: target({ kind: 'behaviour' }),
      readings: behaviour(PHASES, () => ['c1']).map((r, i) => ({ ...r, value: [0, 1 / 3, 1 / 3, 2 / 3, 1 / 3, 2 / 3, 1, 2 / 3, 2 / 3, 1 / 3][i] })),
    }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1 / 3 } },
  },
  {
    id: 'trigger-days-cross-month-end', why: 'a gap raised on 28 April to 2 May (days 27 to 31), the work accepted on day 19: those five days are left out across the month end, so "before" is days 25, 26, 32, 33 and 34',
    input: {
      target: target({ chosenDay: D(19), askDays: [D(19)], trigger: { evaluationDay: D(31), firingSideDays: 5 } }),
      readings: energy([...range(20, 34), ...range(38, 42)]),
      executions: [work({ recordedDay: D(19), acceptance: { option: A, day: D(19) }, sessionDays: [D(35), D(37)] })],
      splitSessions: [], allDisputedSessions: [],
    },
    rules: STRICT, want: { e1: [] }, phases: { e1: { before: [25, 26, 32, 33, 34], after: range(38, 42), sessions: 2, change: 0 } },
  },
  {
    id: 'lighter-last-n-into-a-day', why: 'lighter, N = 2, up to day 9: the last two readings are day 9\'s and one of day 8\'s two, so all of day 8 is left out and "before" is days 3 to 7',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([3, 4, 5, 6, 7, 8, 8, 9, ...range(23, 27)], () => ['c1']) }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: range(3, 7), after: range(23, 27), sessions: 2 } },
  },
  // Slice 2d (App Overwatch, #3005 comments 8243843244 and 8244387324): every clock, sessions on two days, and sessions
  // with only disputed reports.
  {
    id: 'times-every-clock-read', why: 'each reading has two clocks: 09:00 and 11:00 before, 09:00 and 09:01 after. The before median, 10:00, is outside 09:00 to 09:01; the first clocks alone would pass',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i < 5 ? ['09:00:00', '11:00:00'] : ['09:00:00', '09:01:00'])) }),
    rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'times-even-median', why: 'two clocks a reading, 09:00 and 11:00 before and 09:00 and 10:30 after: ten clocks a phase, so each median is the mean of the two middle ones, 10:00 and 09:45, each within the other phase. The upper middle one, 11:00, would be outside 09:00 to 10:30',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i < 5 ? ['09:00:00', '11:00:00'] : ['09:00:00', '10:30:00'])) }),
    rules: STRICT, want: { e1: [] },
  },
  {
    id: 'times-session-crosses-noon', why: 'one session before has clocks at 11:50 and 12:10, every other clock is 12:30: rule (a) fails on the 11:50; the last clock alone would pass',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (day) => (day === 13 ? ['11:50:00', '12:10:00'] : '12:30:00')) }),
    rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'times-unknown-in-after', why: 'two clocks a reading, and one reading after whose clocks are not known: the phase has no time of day (8235173761)',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (day) => (day === 25 ? null : ['17:30:00', '17:40:00'])) }),
    rules: STRICT, want: { e1: ['TIMING_UNDEFINED'] },
  },
  {
    id: 'times-empty-unreadable', why: 'a list of no clocks is not "not known", which is null',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12], () => ['c1'], (day) => (day === 12 ? [] : '17:30:00')) }),
    rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'times-second-clock-unreadable', why: 'every clock is read, the second too: minute 60 is not a clock time',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 12], () => ['c1'], (day) => (day === 12 ? ['17:30:00', '17:60:00'] : '17:30:00')) }),
    rules: STRICT, want: { target: ['UNREADABLE_READING'] },
  },
  {
    id: 'disputed-in-before-afternoon', why: 'the proof case (8233516023): ten readings before and five after, all at 09:00, and a session at 13:00 with only disputed reports on day 8, inside "before": rule (a) fails',
    input: tenBefore([disputed(8, ['13:00:00'])]), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
    phases: { e1: { before: range(6, 10), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'disputed-among-first-five', why: 'the same session on day 3, among the first five readings: a reading there could not have joined "before" (days 6 to 10), so it is not counted (8243843244)',
    input: tenBefore([disputed(3, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-on-first-day-of-before', why: 'on day 6, the day of the first reading in "before": counted',
    input: tenBefore([disputed(6, ['13:00:00'])]), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-day-before-before', why: 'on day 5, the day before "before" starts: a reading there would be the sixth, so not counted',
    input: tenBefore([disputed(5, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-day-before-first-session', why: 'on day 19, with no reading, the day before the first session: counted in "before"',
    input: tenBefore([disputed(19, ['13:00:00'])]), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-on-first-session-day', why: 'on day 20, the first session day: in neither phase',
    input: tenBefore([disputed(20, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-between-sessions', why: 'on day 21, between the sessions: in neither phase',
    input: tenBefore([disputed(21, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-on-last-session-day', why: 'on day 22, the last session day: in neither phase',
    input: tenBefore([disputed(22, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-on-first-day-of-after', why: 'on day 23, the day of the first reading in "after": counted',
    input: tenBefore([disputed(23, ['13:00:00'])]), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-on-last-day-of-after', why: 'on day 27, the day of the last reading in "after": counted',
    input: tenBefore([disputed(27, ['13:00:00'])]), rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-day-after-after', why: 'on day 28, after "after" ends: not counted',
    input: tenBefore([disputed(28, ['13:00:00'])]), rules: STRICT, want: { e1: [] },
  },
  {
    id: 'disputed-clock-unknown', why: 'a session in "before" whose clocks are not known: the phase has no time of day',
    input: tenBefore([disputed(8, null)]), rules: STRICT, want: { e1: ['TIMING_UNDEFINED'] },
  },
  {
    id: 'disputed-coach-unnamed', why: 'a session in "before" with a report that names no coach (observers empty, as improvementRawFacts.ts gives it)',
    input: tenBefore([disputed(8, ['09:00:00'], [])]), rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'disputed-new-coach', why: 'a session in "after" that coach c2 also saw: the coaches before and after differ',
    input: tenBefore([disputed(24, ['09:00:00'], ['c1', 'c2'])]), rules: STRICT, want: { e1: ['OBSERVERS_DIFFER'] },
  },
  {
    id: 'disputed-new-coach-before', why: 'a session in "before" that coach c2 also saw, with c1 alone after: the coaches differ (a planted fault that dropped these coaches before stayed green without this case)',
    input: tenBefore([disputed(8, ['09:00:00'], ['c1', 'c2'])]), rules: STRICT, want: { e1: ['OBSERVERS_DIFFER'] },
  },
  {
    id: 'disputed-coach-unnamed-after', why: 'a session in "after" with a report that names no coach: OBSERVER_UNRECORDED reads "after" too',
    input: tenBefore([disputed(24, ['09:00:00'], [])]), rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
  },
  {
    id: 'disputed-clock-unknown-after', why: 'a session in "after" whose clocks are not known: "after" has no time of day',
    input: tenBefore([disputed(24, null)]), rules: STRICT, want: { e1: ['TIMING_UNDEFINED'] },
  },
  {
    id: 'disputed-after-before-its-readings', why: 'the last session is on day 22 and "after" is 24 to 28: a session on day 23, before the first reading of "after", is counted, as a reading there could have joined it. Its 13:00 is after noon, the rest before',
    input: { ...tenBefore([disputed(23, ['13:00:00'])]), readings: behaviour([...range(1, 10), ...range(24, 28)], () => ['c1'], () => '09:00:00') },
    rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-outside-changes-nothing', why: 'sessions with nothing known, on day 3 and day 21, outside both phases: nothing changes',
    input: tenBefore([disputed(3, null, []), disputed(21, null, [])]), rules: STRICT, want: { e1: [] },
    phases: { e1: { before: range(6, 10), after: range(23, 27), sessions: 2, change: 0.05 } },
  },
  {
    id: 'disputed-moves-the-median', why: 'all afternoon, 17:00 before and after, and a session in "before" with six clocks at 18:00: the before median becomes 18:00, outside 17:00 to 17:00',
    input: base({
      target: target({ kind: 'behaviour', chosenDay: D(0), askDays: [D(0)] }), executions: [work({ recordedDay: D(0), acceptance: { option: A, day: D(0) } })],
      readings: behaviour([...range(1, 10), ...range(23, 27)], () => ['c1'], () => '17:00:00'), allDisputedSessions: [disputed(8, Array(6).fill('18:00:00'))],
    }),
    rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-on-gap-day-strict', why: 'strict, a rule gap raised on days 16 and 17: "before" is 13, 14, 15, 18 and 19, and a 09:00 session on day 16 is on a day rule 2 leaves out, so it is not counted (8243843244)',
    input: base({
      target: target({ kind: 'behaviour', trigger: { evaluationDay: D(17), firingSideDays: 2 } }),
      readings: behaviour([...range(11, 19), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(16, ['09:00:00'])],
    }),
    rules: STRICT, want: { e1: [] }, phases: { e1: { before: [13, 14, 15, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'disputed-beside-gap-days-strict', why: 'the same with the session on day 15, a day of "before": counted, and rule (a) fails',
    input: base({
      target: target({ kind: 'behaviour', trigger: { evaluationDay: D(17), firingSideDays: 2 } }),
      readings: behaviour([...range(11, 19), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(15, ['09:00:00'])],
    }),
    rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-on-gap-day-lighter', why: 'lighter, the same gap and session on day 16: the first option leaves out the days that raised it, so it is not counted',
    input: base({
      target: target({ kind: 'behaviour', trigger: { evaluationDay: D(17), firingSideDays: 2 } }),
      readings: behaviour([...range(11, 19), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(16, ['09:00:00'])],
    }),
    rules: lighter(2), want: { e1: [] }, phases: { e1: { before: [13, 14, 15, 18, 19], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'disputed-in-lighter-last-n', why: 'lighter, N = 3, up to day 9: days 7, 8 and 9 are left out and "before" is 5, 6, 10, 11 and 12. A 09:00 session on day 8 is on a day left out, so it is not counted',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(5, 12), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(8, ['09:00:00'])] }),
    rules: lighter(3), want: { e1: [] }, phases: { e1: { before: [5, 6, 10, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'disputed-before-lighter-last-n', why: 'the same with the session on day 6, before the last three: counted',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(5, 12), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(6, ['09:00:00'])] }),
    rules: lighter(3), want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-on-accept-day-lighter', why: 'the same with the session on day 10, the accept day, which the lighter rule does not count: counted',
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([...range(5, 12), ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(10, ['09:00:00'])] }),
    rules: lighter(3), want: { e1: ['TIMING_DIFFERS'] },
  },
  {
    id: 'disputed-lighter-day-without-reading', why: 'lighter, N = 3, readings on 3 to 6 and 8 to 12: days 6, 8 and 9 are left out, "before" is 4, 5, 10, 11 and 12. Day 7 has no reading, but one there would be among the last three, so a session on day 7 is not counted',
    input: base({
      target: target({ kind: 'behaviour' }), readings: behaviour([3, 4, 5, 6, 8, 9, 10, 11, 12, ...range(23, 27)], () => ['c1']), allDisputedSessions: [disputed(7, ['09:00:00'])],
    }),
    rules: lighter(3), want: { e1: [] }, phases: { e1: { before: [4, 5, 10, 11, 12], after: range(23, 27), sessions: 2 } },
  },
  { id: 'split-in-before', why: 'a session on days 12 and 13, inside "before" (8227183934 item 3)', input: usualSplit([split(12, 13)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  { id: 'split-in-after', why: 'a session on days 25 and 26, inside "after"', input: usualSplit([split(25, 26)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  { id: 'split-on-first-day', why: 'a session on days 10 and 11: day 11 is the first day of "before", a boundary day', input: usualSplit([split(10, 11)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  { id: 'split-ends-day-before', why: 'a session on days 9 and 10, before the span: usable', input: usualSplit([split(9, 10)]), rules: STRICT, want: { e1: [] } },
  {
    id: 'split-before-earlier-readings', why: 'readings on days 1 to 10, so "before" is 6 to 10: a session on days 4 and 5 is before the span, though readings come before it: usable',
    input: { ...tenBefore([]), splitSessions: [split(4, 5)] }, rules: STRICT, want: { e1: [] },
  },
  { id: 'split-on-last-day', why: 'a session on days 27 and 28: day 27 is the last day of "after"', input: usualSplit([split(27, 28)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  { id: 'split-starts-day-after', why: 'a session on days 28 and 29, after the span: usable', input: usualSplit([split(28, 29)]), rules: STRICT, want: { e1: [] } },
  { id: 'split-on-session-days', why: 'a session on days 20 and 21, the work\'s own days', input: usualSplit([split(20, 21)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  {
    id: 'split-before-short-far', why: '"before" has four readings, so placing the session anywhere before the first session could fill it: a session on days 2 and 3 is named too',
    input: usualSplit([split(2, 3)], [...range(12, 15), ...range(23, 27)]), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-no-start-day', why: 'no day to count "before" from, so "before" is empty and the span has no start: a session on days 2 and 3 is named',
    input: base({
      target: target({ kind: 'behaviour', chosenDay: null, askDays: [] }), readings: behaviour(PHASES, () => ['c1']),
      executions: [work({ acceptance: null, recordedDay: null })], splitSessions: [split(2, 3)],
    }),
    rules: STRICT, want: { e1: ['OPTION_NOT_RECORDED', 'NO_START_DAY', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-no-session-days', why: 'work with no session days: nothing after NO_SESSION_DAYS is read (no-session-days), a session on two days included. It can never be usable',
    input: { ...usualSplit([split(12, 13)]), executions: [work({ sessionDays: [] })] },
    rules: STRICT, want: { e1: ['NO_SESSION_DAYS'] },
  },
  {
    id: 'split-after-short-late', why: '"after" has four readings and there is no time limit: a session on days 40 and 41 is named',
    input: usualSplit([split(40, 41)], [...range(11, 15), ...range(23, 26)]), rules: STRICT, want: { e1: ['TOO_FEW_AFTER', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-after-short-past-limit', why: 'the same with "after" limited to 10 days from the last session, day 22: days 40 and 41 are past it',
    input: usualSplit([split(40, 41)], [...range(11, 15), ...range(23, 26)]), rules: { ...STRICT, afterWithinDays: 10 }, want: { e1: ['TOO_FEW_AFTER'] },
  },
  {
    id: 'split-after-short-on-limit', why: 'the same limit with a session on days 32 and 33: day 32 is 10 days after day 22, on the limit',
    input: usualSplit([split(32, 33)], [...range(11, 15), ...range(23, 26)]), rules: { ...STRICT, afterWithinDays: 10 }, want: { e1: ['TOO_FEW_AFTER', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-placing-would-fill', why: 'named for 8244387324: "before" has four readings, 12 to 15, and a session on days 16 and 17. Placed on day 16 as a reading it would fill "before" and the episode would be usable (split-placed-fills). Listed, it is withheld, as a session on two days is never placed; that is not a fault: dropping a session can never make a usable episode',
    input: usualSplit([split(16, 17)], [...range(12, 15), ...range(23, 27)]), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-placed-fills', why: 'the session of split-placing-would-fill placed on day 16 as a reading: usable',
    input: usualSplit([], [...range(12, 16), ...range(23, 27)]), rules: STRICT, want: { e1: [] },
    phases: { e1: { before: range(12, 16), after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'split-withheld-uses-no-reading', why: 'rule 3 runs after the refusal, unchanged (8243843244, answer B): e2 (sessions 30 and 31, asked about on day 23) has four readings before and a session on days 28 and 29, so it is refused and uses no reading; e1 is usable',
    input: base({
      target: target({ kind: 'behaviour', askDays: [D(9), D(23)] }),
      readings: behaviour([...range(11, 15), ...range(23, 27), ...range(32, 36)], () => ['c1']),
      executions: [work(), work({ id: 'e2', startDay: D(29), option: B, recordedDay: D(22), acceptance: { option: B, day: D(22) }, sessionDays: [D(30), D(31)] })],
      splitSessions: [split(28, 29)],
    }),
    rules: STRICT, want: { e1: [], e2: ['TOO_FEW_BEFORE', 'SESSION_ON_TWO_DAYS'] },
  },
  {
    id: 'split-placed-rule-3', why: 'the same session placed on day 28 as a reading: e2 is usable and shares days 24 to 27 with e1, so rule 3 refuses both. Listed, it leaves e1 usable, as answer B accepts',
    input: base({
      target: target({ kind: 'behaviour', askDays: [D(9), D(23)] }),
      readings: behaviour([...range(11, 15), ...range(23, 28), ...range(32, 36)], () => ['c1']),
      executions: [work(), work({ id: 'e2', startDay: D(29), option: B, recordedDay: D(22), acceptance: { option: B, day: D(22) }, sessionDays: [D(30), D(31)] })],
    }),
    rules: STRICT, want: { e1: ['READING_SHARED'], e2: ['READING_SHARED'] },
    phases: { e1: { ...FIVE_FIVE, sessions: 2, level: null }, e2: { before: range(24, 28), after: range(32, 36), sessions: 2, level: null } },
  },
  {
    id: 'split-only-reason-uses-no-reading', why: 'answer B pinned: split-placed-rule-3 with a session on days 33 and 34, in e2\'s "after" only. e2 is refused for it alone and uses no reading, so e1 shares nothing and is usable. Were rule 3 to count e2\'s readings, e1 would be READING_SHARED',
    input: base({
      target: target({ kind: 'behaviour', askDays: [D(9), D(23)] }),
      readings: behaviour([...range(11, 15), ...range(23, 28), ...range(32, 36)], () => ['c1']),
      executions: [work(), work({ id: 'e2', startDay: D(29), option: B, recordedDay: D(22), acceptance: { option: B, day: D(22) }, sessionDays: [D(30), D(31)] })],
      splitSessions: [split(33, 34)],
    }),
    rules: STRICT, want: { e1: [], e2: ['SESSION_ON_TWO_DAYS'] }, phases: { e1: { ...FIVE_FIVE, sessions: 2 } },
  },
  {
    id: 'energy-both-lists-empty', why: 'energy has no sessions on two days and none with disputed reports: both lists empty, as improvementRawFacts.ts gives them',
    input: base(), rules: STRICT, want: { e1: [] }, phases: { e1: { ...FIVE_FIVE, sessions: 2, change: 1.6 } },
  },
  { id: 'split-sessions-missing', why: 'the list is required, so none can be missed', input: base({ splitSessions: undefined as unknown as [] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'disputed-sessions-missing', why: 'the list is required too', input: base({ allDisputedSessions: undefined as unknown as [] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'split-session-no-days', why: 'a session on two days with no day', input: base({ splitSessions: [{ sessionId: 's1', days: [] }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  {
    id: 'split-session-bad-day', why: 'a day that is not a day', input: base({ splitSessions: [{ sessionId: 's1', days: ['2026-04-31', D(12)] }] }), rules: STRICT,
    want: { target: ['UNREADABLE_SESSIONS'] },
  },
  { id: 'split-session-no-id', why: 'a session with no id', input: base({ splitSessions: [{ sessionId: ' ', days: [D(12), D(13)] }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'disputed-session-bad-clock', why: '24:00:00 is not a clock time', input: base({ allDisputedSessions: [disputed(12, ['24:00:00'])] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  {
    id: 'disputed-session-observers-missing', why: 'no record of who observed it, which is not the same as none named',
    input: base({ allDisputedSessions: [{ ...disputed(12, ['17:30:00']), observers: null as unknown as string[] }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'disputed-session-bad-day', why: 'a disputed session on a day that is not a day',
    input: base({ allDisputedSessions: [{ ...disputed(12, ['17:30:00']), day: '2026-04-31' }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'disputed-session-no-id', why: 'a disputed session with no id',
    input: base({ allDisputedSessions: [{ ...disputed(12, ['17:30:00']), sessionId: ' ' }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'disputed-session-times-missing', why: 'no times field at all: improvementRawFacts.ts always gives one, a list or null, so this is not "not known"',
    input: base({ allDisputedSessions: [{ sessionId: 'd1', day: D(12), observers: ['c1'] } as unknown as EpisodeDisputedSession] }), rules: STRICT,
    want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'split-session-same-day-twice', why: 'times-even-median with a session whose two days are one day (R3224-01): it has one day, not two, though its list is two long',
    input: {
      ...base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i < 5 ? ['09:00:00', '11:00:00'] : ['09:00:00', '10:30:00'])) }),
      splitSessions: [{ sessionId: 'broken', days: [D(7), D(7)] }],
    },
    rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'split-session-one-day', why: 'a session on two days with one day: improvementRawFacts.ts lists a session here only when it has two days or more',
    input: base({ splitSessions: [{ sessionId: 's1', days: [D(12)] }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  {
    id: 'session-listed-twice', why: 'the same disputed session twice would count its clocks twice; improvementRawFacts.ts lists each session once, in one list',
    input: base({ allDisputedSessions: [disputed(12, ['17:30:00']), disputed(12, ['17:30:00'])] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] },
  },
  // ── slice 3a: where a Python copy could be wrong and still pass (null forms, booleans, text, NaN, -0) ──
  { id: 'session-days-null', why: 'session days that are null, not a list', input: base({ executions: [work({ sessionDays: null as never })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'split-days-null', why: 'a session on two days whose days are null', input: base({ splitSessions: [{ sessionId: 'split-x', days: null as never }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  {
    id: 'reading-observers-hold-null', why: 'a reading whose coaches hold a null', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, (day) => (day === 12 ? ['c1', null as never] : ['c1'])) }),
  },
  {
    id: 'reading-observers-text', why: 'a reading whose coaches are text, not a list', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, (day) => (day === 12 ? ('c1' as never) : ['c1'])) }),
  },
  { id: 'disputed-observers-hold-null', why: 'a disputed session whose coaches hold a null', input: base({ allDisputedSessions: [disputed(12, ['17:30:00'], [null as never])] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'disputed-observers-text', why: 'a disputed session whose coaches are text, not a list', input: base({ allDisputedSessions: [disputed(12, ['17:30:00'], 'c1' as never)] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'energy-value-true', why: 'a check-in of true is not the whole number 1', input: base({ readings: BASE_READINGS.map((r, i) => (i === 0 ? { ...r, value: true as never } : r)) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  {
    id: 'behaviour-value-true', why: 'a share of true is not the number 1', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1']).map((r, i) => (i === 3 ? { ...r, value: true as never } : r)) }),
  },
  { id: 'confounded-one', why: 'a coach\'s review of 1 is not true', input: base({ executions: [work({ confounded: 1 as never })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'firing-days-true', why: 'a count of firing days of true is not 1', input: base({ target: target({ trigger: { evaluationDay: D(5), firingSideDays: true as never } }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'option-version-true', why: 'an option version of true is not 1', input: base({ executions: [work({ option: { ...A, version: true as never } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'last-n-true', why: 'a lastN of true is not a whole number', input: base(), rules: lighter(true as never), want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'after-within-true', why: 'an afterWithinDays of true is not a whole number', input: base(), rules: { ...STRICT, afterWithinDays: true as never }, want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'last-n-infinity', why: 'a lastN of Infinity is not a whole number', input: base(), rules: lighter(Infinity), want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'after-within-nan', why: 'an afterWithinDays of NaN is not a whole number', input: base(), rules: { ...STRICT, afterWithinDays: NaN }, want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'rule2-text', why: 'a rule 2 given as text has no version', input: base(), rules: { rule2: 'strict' as never, afterWithinDays: null }, want: { throws: 'EPISODE_RULES_INVALID' } },
  {
    id: 'behaviour-value-nan', why: 'a share of NaN is not a number in 0 to 1', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1']).map((r, i) => (i === 3 ? { ...r, value: NaN } : r)) }),
  },
  { id: 'energy-value-infinity', why: 'a check-in of Infinity is not a whole number', input: base({ readings: BASE_READINGS.map((r, i) => (i === 0 ? { ...r, value: Infinity } : r)) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  { id: 'firing-days-infinity', why: 'a count of firing days of Infinity is not a whole number', input: base({ target: target({ trigger: { evaluationDay: D(5), firingSideDays: Infinity } }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  {
    id: 'behaviour-value-minus-zero', why: 'a share of -0 is read, and comes out as it went in', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1']).map((r, i) => (i === 0 ? { ...r, value: -0 } : r)) }),
  },
  { id: 'execution-id-bom', why: 'an execution id that is only U+FEFF is blank to JavaScript trim', input: base({ executions: [work({ id: '\ufeff' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  { id: 'split-id-bom', why: 'a session on two days whose id is only U+FEFF', input: base({ splitSessions: [{ ...split(30, 31), sessionId: '\ufeff' }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'disputed-id-bom', why: 'a disputed session whose id is only U+FEFF', input: base({ allDisputedSessions: [{ ...disputed(12, ['17:30:00']), sessionId: '\ufeff' }] }), rules: STRICT, want: { target: ['UNREADABLE_SESSIONS'] } },
  { id: 'execution-id-nel', why: 'an execution id that is only U+0085 is not blank: JavaScript trim keeps it (Python strip does not)', input: base({ executions: [work({ id: '\u0085' })] }), rules: STRICT, want: { '\u0085': [] } },
  {
    id: 'coach-bom', why: 'a coach named only U+FEFF is no coach named', rules: STRICT, want: { e1: ['OBSERVER_UNRECORDED'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['\ufeff']) }),
  },
  {
    id: 'coach-nel', why: 'a coach named only U+0085 is named: JavaScript trim keeps it', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['\u0085']) }),
  },
  { id: 'reading-day-trailing-newline', why: 'a day with a newline after it is not a day: JavaScript $ ends the text', input: base({ readings: BASE_READINGS.map((r, i) => (i === 0 ? { ...r, day: `${r.day}\n` } : r)) }), rules: STRICT, want: { target: ['UNREADABLE_READING'] } },
  { id: 'ask-day-full-width', why: 'a day in full-width digits is not a day: JavaScript \\d is 0 to 9', input: base({ target: target({ askDays: ['\uff12\uff10\uff12\uff16-\uff10\uff14-\uff11\uff10'] }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'chosen-day-year-zero', why: 'the day 0000-01-01 is a day to Date', input: base({ target: target({ chosenDay: '0000-01-01' }) }), rules: STRICT, want: { e1: [] } },
  {
    id: 'clock-trailing-newline', why: 'a clock with a newline after it is not a clock', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i === 2 ? '17:30:00\n' : '17:30:00')) }),
  },
  {
    id: 'clock-full-width', why: 'a clock with a full-width digit where \\d reads is not a clock: JavaScript \\d is 0 to 9', rules: STRICT, want: { target: ['UNREADABLE_READING'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => (i === 2 ? '1\uff17:30:00' : '17:30:00')) }),
  },
  { id: 'after-within-left-out', why: 'rules with no afterWithinDays (key absent) are refused: only null means none', input: base(), rules: { rule2: { version: 'strict' } } as never, want: { throws: 'EPISODE_RULES_INVALID' } },
  { id: 'rules-null', why: 'no rules at all are refused, before the input is read', input: null as unknown as EpisodeInput, rules: null as never, want: { throws: 'EPISODE_RULES_INVALID' } },
  {
    id: 'five-before-on-one-day', why: 'five readings before, all on one day: an edge before the first of them splits no day', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([15, 15, 15, 15, 15, ...range(23, 27)], () => ['c1']) }),
    phases: { e1: { before: [15, 15, 15, 15, 15], after: range(23, 27), sessions: 2 } },
  },
  {
    id: 'day-split-skips-rule-5', why: 'on a split day rule 5 is not read, so other coaches after add no reason', rules: STRICT, want: { e1: ['DAY_SPLIT'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, ...range(11, 15), ...range(23, 27)], (day) => (day < 20 ? ['c1'] : ['c2'])) }),
  },
  { id: 'trigger-text', why: 'a trigger given as text has no evaluation day', input: base({ target: target({ trigger: 'x' as never }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'acceptance-text', why: 'an acceptance given as text has no option', input: base({ executions: [work({ acceptance: 'x' as never })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  // The last case written before slice 3a stays last, so the file's diff only adds lines.
  // ── fresh-context review of B: places a copy could still be wrong and pass ──
  {
    id: 'before-all-minus-zero', why: 'five shares of -0 before: the starting level is 0, a running total from 0 drops the sign', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1']).map((r, i) => (i < 5 ? { ...r, value: -0 } : r)) }),
  },
  {
    id: 'rule-4-reasons-in-list-order', why: 'confounded, other work in the span, then work not placed: the reasons come in the list order, not the order found', rules: STRICT,
    want: { e1: ['OTHER_WORK_NOT_PLACED', 'OTHER_WORK_IN_SPAN', 'CONFOUNDED'], e2: ['TOO_FEW_BEFORE'], e3: ['NO_SESSION_DAYS'] },
    input: base({ executions: [work({ confounded: true }), work({ id: 'e2', option: B, acceptance: { option: B, day: D(10) }, sessionDays: [D(13)] }), work({ id: 'e3', option: C, acceptance: null, sessionDays: [] })] }),
    removed: 1,
  },
  {
    id: 'clock-one-second-before-noon', why: '11:59:59 is before 12:00:00, so 11:00:00 and 11:59:59 are the same half of the day', rules: STRICT, want: { e1: [] },
    input: timed(['11:59:59', '11:59:59', '11:59:59', '11:59:59', '11:59:59'], ['11:59:59', '11:59:59', '11:59:59', '11:59:59', '11:00:00']),
  },
  {
    id: 'median-of-two-clocks-in-seconds', why: 'an even median is the mean in seconds (17:00:00 and 18:00:00 give 17:30:00), inside 17:20:00 to 17:35:00', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1'], (_day, i) => ([['17:00:00', '18:00:00'], '17:00:00', '17:00:00', '18:00:00', '18:00:00', '17:20:00', '17:30:00', '17:30:00', '17:35:00', '17:35:00'] as const)[i]) }),
  },
  { id: 'decrease-no-change', why: 'better is decrease and nothing moved: the change is 0, not -0 (0 - rise)', input: base({ target: target({ better: 'decrease' }), readings: energy(PHASES) }), rules: STRICT, want: { e1: [] } },
  {
    id: 'mean-is-a-running-total', why: 'shares of 0.1, 0.1, 0.1, 0.2 and 0.1 before: a running total from 0 gives 0.12, a compensated sum 0.12000000000000002', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['c1']).map((r, i) => ({ ...r, value: [0.1, 0.1, 0.1, 0.2, 0.1, 0.3, 0.1, 0.2, 0.7, 0.1][i] })) }),
  },
  { id: 'target-list', why: 'a target given as a list is an object with no fields: no direction, no kind, and readings read as shares', input: base({ target: [] as never }), rules: STRICT, want: { target: ['NO_DIRECTION', 'UNREADABLE_TARGET', 'UNREADABLE_READING'] } },
  {
    id: 'sessions-across-year-zero', why: 'sessions on 0000-12-31 and 0001-01-01 are one day apart', rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
    input: base({ executions: [work({ sessionDays: ['0000-12-31', '0001-01-01'] })] }),
    phases: { e1: { before: [], after: range(11, 15), sessions: 2, days: 1 } },
  },
  { id: 'execution-id-all-js-whitespace', why: 'an execution id made of every character String.prototype.trim removes is blank', input: base({ executions: [work({ id: '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff' })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] } },
  {
    id: 'coaches-trim-keeps', why: 'coaches named U+0085, U+180E, U+200B and U+001C to U+001F are named: JavaScript trim keeps each', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, () => ['\u0085', '\u180e', '\u200b', '\u001c', '\u001d', '\u001e', '\u001f']) }),
  },
  // ── after the outside reviews of #3238 (8253895681, with 8253935093) ──
  {
    id: 'timing-median-half-a-second', why: 'clocks all 13:00:00 before; each reading after states 13:00:00 and 13:00:01, so the median after is half a second later', rules: STRICT, want: { e1: ['TIMING_DIFFERS'] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, (day) => (day % 2 ? ['c1', 'c2'] : ['c2', 'c1']), (_day, i) => (i < 5 ? '13:00:00' : ['13:00:00', '13:00:01'])) }),
  },
  {
    id: 'demand-level-null-in-acceptance', why: 'the acceptance has no demand level and the record has B: not the same option, so hand-picked', rules: STRICT, want: { e1: [] },
    input: base({ executions: [work({ acceptance: { option: { ...A, demandLevel: null }, day: D(10) } })] }), phases: { e1: { ...FIVE_FIVE, sessions: 2, chosen: false } },
  },
  {
    id: 'demand-level-null-in-record', why: 'the record has no demand level and the acceptance has B: not the same option, so hand-picked', rules: STRICT, want: { e1: [] },
    input: base({ executions: [work({ option: { ...A, demandLevel: null } })] }), phases: { e1: { ...FIVE_FIVE, sessions: 2, chosen: false } },
  },
  {
    id: 'day-split-before-confounded', why: 'a split day before, and the coach called it confounded: rule 4 counts it as removed', rules: STRICT, want: { e1: ['DAY_SPLIT', 'CONFOUNDED'] }, removed: 1,
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour([11, 11, 12, 13, 14, 15, ...range(23, 27)], () => ['c1']), executions: [work({ confounded: true })] }),
  },
  { id: 'no-readings', why: 'no reading at all: too few both sides', input: base({ readings: [] }), rules: STRICT, want: { e1: ['TOO_FEW_BEFORE', 'TOO_FEW_AFTER'] } },
  { id: 'no-executions', why: 'no piece of work: the target is read, with no episode', input: base({ executions: [] }), rules: STRICT, want: {} },
  { id: 'chosen-day-leap-2024', why: 'chosen on 2024-02-29, a real day', input: base({ target: target({ chosenDay: '2024-02-29' }) }), rules: STRICT, want: { e1: [] } },
  { id: 'chosen-day-leap-2026', why: '2026-02-29 is not a day', input: base({ target: target({ chosenDay: '2026-02-29' }) }), rules: STRICT, want: { target: ['UNREADABLE_TARGET'] } },
  { id: 'split-three-days-in-before', why: 'a session on 1, 2 and 12 April: one of its days is in "before"', input: usualSplit([split(0, 1, 11)]), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  {
    id: 'after-limit-85-days', why: 'the fifth reading after is on 17 July, 85 days after the last session on 23 April, and the limit is 85', rules: { ...STRICT, afterWithinDays: 85 }, want: { e1: [] },
    input: base({ readings: energy([...range(11, 15), 23, 24, 25, 26, 107]) }),
  },
  {
    id: 'lighter-last-n-86', why: 'lighter, N of 86, with 84 readings from 13 January to 6 April and two more up to the ask: all go, so before is short', rules: lighter(86), want: { e1: ['TOO_FEW_BEFORE'] },
    input: base({
      target: target({ chosenDay: D(7), askDays: [D(7)] }), readings: energy([...range(-78, 7), ...range(12, 15), ...range(23, 27)]),
      executions: [work({ recordedDay: D(16), acceptance: { option: A, day: D(16) } })],
    }),
    phases: { e1: { before: range(12, 15), after: range(23, 27), sessions: 2 } },
  },
  ...([['nan', NaN], ['infinity', Infinity], ['minus-infinity', -Infinity]] as const).map(([name, version]) => ({
    id: `option-version-${name}`, why: `a recorded option whose version is ${String(version)}: not a whole number`,
    input: base({ executions: [work({ option: { ...A, version } })] }), rules: STRICT, want: { target: ['UNREADABLE_EXECUTION'] as TargetReason[] },
  })),
  {
    id: 'execution-ids-differ-by-a-space', why: 'ids e1 and " e1" are two pieces of work, not one listed twice: text is never trimmed when compared', rules: STRICT,
    input: base({ executions: [work(), work({ id: ' e1' })] }), want: { e1: ['OTHER_WORK_IN_SPAN'], ' e1': ['OTHER_WORK_IN_SPAN'] },
  },
  {
    id: 'session-ids-differ-by-a-space', why: 'disputed sessions "disputed-12" and " disputed-12" are two sessions', rules: STRICT, want: { e1: [] },
    input: base({ allDisputedSessions: [disputed(12, ['17:30:00']), { ...disputed(12, ['17:30:00']), sessionId: ' disputed-12' }] }),
  },
  {
    id: 'acceptance-lineage-with-a-space', why: 'an acceptance of " drill-a" is not the recorded drill-a', rules: STRICT, want: { e1: ['TOO_FEW_BEFORE'] },
    input: base({ executions: [work({ acceptance: { option: { ...A, lineage: ' drill-a' }, day: D(5) }, recordedDay: D(12) })] }),
  },
  ...[' c1', 'C1'].map((coach) => ({
    id: `coach-${coach === 'C1' ? 'upper-case' : 'with-a-space'}`, why: `"${coach}" after is another coach than c1: never trimmed or folded`, rules: STRICT,
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, (day) => (day === 25 ? ['c1', coach] : ['c1'])) }), want: { e1: ['OBSERVERS_DIFFER'] as EpisodeReason[] },
  })),
  {
    id: 'same-coaches-other-order-first-after', why: 'the first reading after lists the two coaches in the other order: the same coaches', rules: STRICT, want: { e1: [] },
    input: base({ target: target({ kind: 'behaviour' }), readings: behaviour(PHASES, (day) => (day === 23 || day % 2 === 0 ? ['c2', 'c1'] : ['c1', 'c2'])) }),
  },
  { id: 'energy-split-in-before', why: 'energy work, a session on 13 and 14 April in "before"', input: base({ splitSessions: [split(12, 13)] }), rules: STRICT, want: { e1: ['SESSION_ON_TWO_DAYS'] } },
  {
    id: 'no-option-no-session-days-confounded', why: 'no option, no session day, and the coach called it confounded: all three are listed', rules: STRICT,
    input: base({ executions: [work({ option: null, sessionDays: [], confounded: true })] }), want: { e1: ['OPTION_NOT_RECORDED', 'NO_SESSION_DAYS', 'CONFOUNDED'] },
  },
  {
    id: 'session-in-both-lists', why: 'one session listed as on two days and as disputed',
    input: base({ splitSessions: [split(12, 13)], allDisputedSessions: [{ ...disputed(12, ['17:30:00']), sessionId: 'split-12-13' }] }), rules: STRICT,
    want: { target: ['UNREADABLE_SESSIONS'] },
  },
];

function run(c: GoldenCase): unknown {
  try {
    return buildEpisodes(c.input, c.rules);
  } catch (error) {
    return { throws: (error as Error).message.split(':')[0] };
  }
}

/** JSON has no NaN, Infinity or -0: each is written as a marker the Python copy reads back (golden_compare.decode). */
const marker = (_key: string, value: unknown): unknown => {
  if (typeof value === 'number' && !Number.isFinite(value)) return { $nonFinite: String(value) };
  if (typeof value === 'number' && Object.is(value, -0)) return { $minusZero: true };
  return value;
};
const revive = (_key: string, value: unknown): unknown => {
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
  if (keys.length === 1 && keys[0] === '$nonFinite') return Number((value as { $nonFinite: string }).$nonFinite);
  if (keys.length === 1 && keys[0] === '$minusZero') return -0;
  return value;
};

function buildGolden(): string {
  const head = JSON.stringify({
    note: 'Golden vectors for buildEpisodes (apps/web/src/server/pilot/improvementEpisodes.ts), SHADOW item 21 slice 2a. Written by improvementEpisodesGolden.test.ts; never edit by hand. Days are gym days; reading and execution order is the input order. Rule values are fixtures chosen to land on an edge; none is approved. Every record is made up. A case that throws gives the error code before its colon.',
    episode_reasons: EPISODE_REASONS,
    target_reasons: TARGET_REASONS,
  }).slice(0, -1);
  // Every character outside ASCII is written escaped, so the file holds no invisible character; it parses to the same text.
  const lines = CASES.map((c) => JSON.stringify({ id: c.id, why: c.why, input: c.input, rules: c.rules, expected: run(c) }, marker)
    .replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`));
  return `${head},\n"cases": [\n${lines.join(',\n')}\n]}\n`;
}

describe('episode golden vectors', () => {
  const text = buildGolden();

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s gives the reasons written down for it', (_id, c) => {
    const got = run(c) as {
      throws?: string; state?: string; reasons?: string[]; episodes?: { executionId: string; reasons: string[] }[]; removedByRule4?: number;
    };
    if ('throws' in c.want) {
      expect(got).toEqual({ throws: c.want.throws });
    } else if ('target' in c.want) {
      expect(got.state).toBe('unreadable');
      expect(got.reasons).toEqual(c.want.target);
    } else {
      expect(got.state).toBe('read');
      expect(Object.fromEntries(got.episodes!.map((e) => [e.executionId, e.reasons]))).toEqual(c.want);
      if (c.removed !== undefined) expect(got.removedByRule4).toBe(c.removed);
    }
  });

  it.each(CASES.filter((c) => c.phases).map((c) => [c.id, c] as const))('%s takes the readings written down for it', (_id, c) => {
    const result = run(c) as EpisodesResult;
    for (const [id, want] of Object.entries(c.phases!)) {
      const episode = result.episodes.find((e) => e.executionId === id)!;
      const days = (side: readonly number[]) => side.map((i) => c.input.readings[i].day);
      expect([days(episode.before), days(episode.after), episode.sessions]).toEqual([want.before.map(D), want.after.map(D), want.sessions]);
      if (want.change !== undefined) expect(episode.change).toBeCloseTo(want.change, 12);
      if (want.days !== undefined) expect(episode.daysFirstToLast).toBe(want.days);
      if (want.lastFive !== undefined) expect(days(episode.lastFiveBeforeFirstSession)).toEqual(want.lastFive.map(D));
      if (want.level === null) expect([episode.startingLevel, episode.change]).toEqual([null, null]);
      if (want.chosen !== undefined) expect(episode.chosenThroughOptions).toBe(want.chosen);
    }
  });

  it('each case read back from the committed file gets the answer the file holds, as the Python copy reads it', () => {
    // The file, not the objects in memory: these can hold what JSON cannot (undefined in a list, a shared reference).
    const file = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'), revive) as { cases: (GoldenCase & { readonly expected: unknown })[] };
    expect(file.cases.map((c) => c.id)).toEqual(CASES.map((c) => c.id));
    for (const c of file.cases) {
      expect([c.id, JSON.stringify(run(c) ?? null, marker)]).toEqual([c.id, JSON.stringify(c.expected, marker)]);
    }
  });

  it('case ids are unique, and the cases reach every reason', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    const wants = CASES.map((c) => c.want);
    const episodeReasons = wants.flatMap((w) => ('throws' in w || 'target' in w ? [] : Object.values(w).flat()));
    const targetReasons = wants.flatMap((w) => ('target' in w ? w.target : []));
    expect([...new Set(episodeReasons)].sort()).toEqual([...EPISODE_REASONS].sort());
    expect([...new Set(targetReasons)].sort()).toEqual([...TARGET_REASONS].sort());
  });
});
