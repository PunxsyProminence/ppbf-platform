/**
 * Golden vectors for the comparison (SHADOW item 21, slice 2b; docs/current/SHADOW_IMPROVE_DESIGN.md sections 3.2, 3.3,
 * 4.3 and 4.5; the arms of section 8, with (d) and (e) as App Overwatch defined them in #3005 comment 8188849183, and
 * (d)'s wider range as #3005 comment 8260149734 changed it, centred on (d)'s own fit by #3242 comment 8275103378).
 *
 * The simulation (slice 3) will run a Python copy of improvementComparison.ts. This suite writes what the TypeScript gives
 * for a fixed set of made-up records to research/sim/golden/improvement_comparison.json and fails when the file no longer
 * matches. Each case's input is the episodes result buildEpisodes really returns for its records, so the copy is held to
 * inputs 2a can produce. Each case also carries what a person wrote down for it before the run (the named option or why
 * none, and some answers), so a wrong answer cannot be written into the file without this suite failing. The Python
 * copy, research/sim/ppbf_sim/improvement_comparison.py, is held to this file by
 * research/sim/tests/test_improvement_comparison_golden.py; its section is in research/sim/README.md.
 *
 * NO POLICY LIVES HERE. The confidence, allowance, band edges, K0, smallest change and the ruling C values are fixtures
 * chosen to land on a branch, not values anyone approved. Every record is made up.
 *
 * To regenerate after a deliberate change:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementComparisonGolden
 * and commit the file.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  ABSTAIN_REASONS,
  ANSWERS,
  compareOptions,
  NOT_KNOWN_REASONS,
  optionKey,
  tMultiple,
  type AbstainReason,
  type Answer,
  type ComparisonArms,
  type ComparisonValues,
  type OptionStanding,
  type Setting,
  type WorkSetting,
} from './improvementComparison';
import { buildEpisodes, type EpisodeExecution, type EpisodeReading, type EpisodesResult, type RecordedOption } from './improvementEpisodes';
import type { DualCriterionRule, SingleCaseDesignPolicy } from './patterns/inference/singleCase';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/improvement_comparison.json');
const ERRORS_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/improvement_comparison_errors.json');

// Parity fixtures, not policy (see header).
const POLICY: SingleCaseDesignPolicy = {
  policyVersion: 'golden-fixture', ratifiedByAccountId: 'fixture-account', ratifiedAt: '2026-01-01T00:00:00Z',
  minimumBaselineObservations: 5, minimumTreatmentObservations: 5, minimumNonoverlap: 0.8, maximumBaselineTrend: 0.5, significanceLevel: 0.05,
};
const RULE: DualCriterionRule = { baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.75 };
const VALUES: ComparisonValues = {
  confidence: 0.9, allowance: 1, minEpisodesPerOption: 1, bandEdges: { sessions: [], days: [], startingLevel: [] },
  smallestChange: null, episodeBar: { singleCasePolicy: POLICY, dualCriterionRule: RULE },
};
const ARMS: ComparisonArms = { order: 'difference', pull: null, range: 'simple' };

const option = (lineage: string): RecordedOption => ({ kind: 'drill', lineage, version: 1, demandLevel: 'A' });
const [A, B, C] = [option('drill-a'), option('drill-b'), option('drill-c')];
const [KA, KB, KC] = [A, B, C].map(optionKey);
const DRILL_D = option('drill-d');
const KD = optionKey(DRILL_D);
const W: RecordedOption = { kind: 'workout', lineage: 'workout-w', version: 1, demandLevel: 'A' };
const KW = optionKey(W);
const CLEAR: OptionStanding = { limit: 'clear' };
const allClear = (...keys: string[]) => Object.fromEntries(keys.map((key) => [key, CLEAR]));

/** One piece of work: its option, five readings before, five after, its sessions, the days from first to last,
 * whether the coach's review calls it confounded (its episode is then unusable, with its readings still filled), and
 * its execution id, w1, w2 and so on unless given. */
interface Work {
  readonly option: RecordedOption; readonly before: readonly number[]; readonly after: readonly number[]; readonly sessions?: number; readonly days?: number;
  readonly confounded?: boolean; readonly id?: string;
}
const STRONG = { before: [2, 3, 2, 3, 2], after: [4, 5, 4, 5, 4] }; // change 2.0
const FLAT = { before: [3, 2, 3, 2, 3], after: [3, 2, 3, 3, 2] }; // change 0
const MODEST = { before: [2, 3, 2, 3, 2], after: [3, 2, 3, 3, 3] }; // change 0.4
const HARMFUL = { before: [4, 5, 4, 5, 4], after: [2, 3, 2, 3, 2] }; // change -2.0
const RISING = { before: [1, 2, 3, 4, 5], after: [5, 5, 5, 5, 5] }; // baseline already improving: ruling C abstains

const D = (n: number): string => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

/** Lays each piece of work in its own 40-day block, begun on its first session, so every episode is usable but those
 * called confounded, which are unusable for that reason alone. */
function episodes(works: readonly Work[], on: { readonly kind?: 'energy' | 'behaviour'; readonly better?: 'increase' | 'decrease' } = {}): EpisodesResult {
  const kind = on.kind ?? 'energy';
  // Coach-observed readings carry one coach and one time, so rule 5 holds.
  const seen = kind === 'behaviour' ? { observers: ['c1'], times: ['17:30:00'] } : { observers: null };
  const readings: EpisodeReading[] = [];
  const executions: EpisodeExecution[] = [];
  const askDays: string[] = [];
  works.forEach((work, i) => {
    const start = i * 40;
    const sessions = work.sessions ?? 2;
    const days = work.days ?? (sessions > 1 ? sessions - 1 : 0);
    const first = start + 6;
    const sessionDays = Array.from({ length: sessions }, (_, s) => D(s === sessions - 1 ? first + days : first + Math.min(s, days)));
    askDays.push(D(start));
    work.before.forEach((value, k) => readings.push({ day: D(start + 1 + k), value, ...seen }));
    work.after.forEach((value, k) => readings.push({ day: D(first + days + 1 + k), value, ...seen }));
    executions.push({
      id: work.id ?? `w${i + 1}`, adherence: 'delivered_as_planned', startDay: D(first), option: work.option, recordedDay: D(start),
      acceptance: { option: work.option, day: D(start) }, sessionDays, confounded: work.confounded ?? false,
    });
  });
  const result = buildEpisodes({ target: { kind, better: on.better ?? 'increase', chosenDay: D(0), askDays, trigger: null }, readings, executions, splitSessions: [], allDisputedSessions: [] },
    { rule2: { version: 'strict' }, afterWithinDays: null });
  result.episodes.forEach((e, i) => {
    const ok = works[i].confounded
      ? !e.usable && e.reasons.join() === 'CONFOUNDED' && e.beforeValues.length === 5 && e.afterValues.length === 5
      : e.usable;
    if (!ok) throw new Error(`fixture: episode ${e.executionId} is not as laid out`);
  });
  return result;
}

interface Want {
  readonly named: string | null;
  readonly abstain: AbstainReason | null;
  /** Answers by option key, in the one band. */
  readonly answers?: Readonly<Record<string, Answer>>;
  readonly improvedAfter?: Readonly<Record<string, boolean>>;
  readonly leftOutForLimit?: readonly string[];
  readonly confirm?: readonly string[];
  readonly unreadable?: readonly string[];
  /** What each band names, by band key. */
  readonly bandNamed?: Readonly<Record<string, string | null>>;
  /** Each band's comparable options, by band key. */
  readonly comparable?: Readonly<Record<string, readonly string[]>>;
  /** The options the named option was compared with. */
  readonly comparedWith?: readonly string[];
  /** The options each band's named option was compared with, by band key. */
  readonly bandComparedWith?: Readonly<Record<string, readonly string[]>>;
  /** Episodes' bands, by execution id: only the ids given are checked. */
  readonly episodeBands?: Readonly<Record<string, string>>;
  /** The band keys, in the order given. */
  readonly bandOrder?: readonly string[];
  /** Episodes' own answers, by execution id: only the ids given are checked. */
  readonly episodeAnswers?: Readonly<Record<string, Answer>>;
  /** Each option's setting standing in each band, by band key and option key. */
  readonly bandSettings?: Readonly<Record<string, Readonly<Record<string, Setting | null>>>>;
  /** Lows of the difference test, [option, against, low], in the first band that has the pair, worked out apart from this code (scipy's t), to 9 places. */
  readonly lows?: readonly (readonly [string, string, number])[];
}

interface GoldenCase {
  readonly id: string;
  readonly why: string;
  readonly episodes: EpisodesResult;
  readonly standings: Readonly<Record<string, OptionStanding>>;
  /** Setting standings by execution id: every piece of work shown elsewhere, unless the case says. */
  readonly settings?: Readonly<Record<string, WorkSetting>>;
  readonly values: ComparisonValues;
  readonly arms: ComparisonArms;
  /** The kind ordered: drill, unless the case says. */
  readonly kind?: string;
  readonly want: Want | { readonly throws: string };
}

const TWO = episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }]);
const PER_SESSION = episodes([{ option: A, ...STRONG, sessions: 10, days: 9 }, { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3], sessions: 1 }]);
const PULL = episodes([{ option: A, ...STRONG }, ...Array.from({ length: 4 }, () => ({ option: B, before: [2, 3, 2, 3, 2], after: [3, 4, 3, 4, 3] }))]);
const SCATTER = episodes([
  { option: A, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5] }, { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] },
  { option: B, ...FLAT }, { option: B, ...FLAT },
]);
/** A leads the short band and B the long one, each by a whole range, with any pieces of work added to the long band. */
const crossed = (...more: Work[]) => episodes([
  { option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }, ...more,
]);
const twoBands = (edges: number[]): ComparisonValues => ({ ...VALUES, bandEdges: { ...VALUES.bandEdges, sessions: edges } });
/** The outside review's own inputs (#3191 comment 8232384123): confidence 0.95 and the given session edges, 5 unless said. */
const review = (edges: number[] = [5]): ComparisonValues => ({ ...twoBands(edges), confidence: 0.95 });
/** Setting standings for w1, w2, ... in order. */
const marks = (...words: Setting[]): Readonly<Record<string, WorkSetting>> => Object.fromEntries(words.map((standing, i) => [`w${i + 1}`, { standing }]));
/** A against B, once each: A from [2, 3, 2, 3, 2] to `after`, B with no change. Spread (3.6 + A's after scatter) / 16. */
const nearZero = (after: number[]) => episodes([{ option: A, before: [2, 3, 2, 3, 2], after }, { option: B, ...FLAT }]);

// Slice 3a, the Python copy: text and numbers in option keys, and the order of a sort.
const LONE = option('\uDC00dr\uD83Dill-\uD83D'); // a low half first, a high half inside and one last, each alone: JSON.stringify escapes all
const ACCENTED = option('drill-\u00e9');
const BIG: RecordedOption = { kind: 'drill', lineage: 'drill-a', version: 2 ** 60, demandLevel: 'A' };
const HUGE: RecordedOption = { kind: 'drill', lineage: 'drill-b', version: 1e21, demandLevel: null };
// U+1F94A is the pair D83E DD4A in UTF-16, so it sorts before U+E000; by code point it would sort after.
const [AX, AY, PX, PY] = ['\u{1F94A}-x', '\u{1F94A}-y', '\uE000-x', '\uE000-y'].map((lineage) => option(lineage));
/** A value of a type the TypeScript does not declare, as a caller in JavaScript could pass it. */
const odd = <T>(value: unknown): T => value as T;
/** A value or arm the setup check refuses, on TWO. */
const refused = (id: string, why: string, values: ComparisonValues, arms: ComparisonArms = ARMS, kind?: string): GoldenCase => ({
  id, why, episodes: TWO, standings: {}, values, arms, ...(kind === undefined ? {} : { kind }), want: { throws: 'COMPARISON_SETUP_INVALID' },
});
const pulled = (pull: number): ComparisonArms => ({ order: 'pulled', pull, range: 'simple' });
const NONE_USABLE = episodes([{ option: A, ...STRONG, confounded: true }, { option: B, ...FLAT, confounded: true }]);
const UNREADABLE = buildEpisodes({ target: { kind: 'energy', better: null, chosenDay: null, askDays: [], trigger: null }, readings: [], executions: [], splitSessions: [], allDisputedSessions: [] },
  { rule2: { version: 'strict' }, afterWithinDays: null });
const NO_POLICY: ComparisonValues = { ...VALUES, episodeBar: odd({ singleCasePolicy: null, dualCriterionRule: RULE }) };
/** Every five readings the same: no spread. */
const LEVEL = episodes([{ option: A, before: [2, 2, 2, 2, 2], after: [4, 4, 4, 4, 4] }, { option: B, before: [3, 3, 3, 3, 3], after: [3, 3, 3, 3, 3] }]);
const NEAR_TIE = episodes([{ option: A, ...STRONG }, { option: A, before: [2, 3, 2, 3, 2], after: [3, 4, 3, 4, 3] }, { option: B, ...FLAT }]);
const lay = (rows: readonly (readonly [RecordedOption, number[], number[]])[]) => episodes(rows.map(([o, before, after]) => ({ option: o, before, after })));
const WIDER: ComparisonArms = { ...ARMS, range: 'wider' };
const edgesOf = (bandEdges: unknown): ComparisonValues => ({ ...VALUES, bandEdges: odd(bandEdges) });

const CASES: GoldenCase[] = [
  {
    id: 'named-clear', why: 'A is higher after, and higher than B by a whole range above zero',
    episodes: TWO, standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'either_way' }, improvedAfter: { w1: true, w2: false } },
  },
  {
    id: 'no-episode-bar', why: 'no approved ruling C values for episodes: every answer is not known, nothing is named',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, episodeBar: null }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' }, improvedAfter: { w1: false, w2: false } },
  },
  {
    id: 'ruling-c-abstains-on-one', why: 'ruling C abstains on one of A\'s episodes, so A\'s answer is not known',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...RISING }, { option: B, ...FLAT }]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'either_way' }, episodeAnswers: { w1: 'after_better', w2: 'not_known' } },
  },
  {
    id: 'spread-zero', why: 'every reading the same within its five: no spread, no range, nothing said',
    episodes: episodes([{ option: A, before: [2, 2, 2, 2, 2], after: [4, 4, 4, 4, 4] }, { option: B, before: [3, 3, 3, 3, 3], after: [3, 3, 3, 3, 3] }]),
    standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' } },
  },
  {
    id: 'one-option', why: 'fewer than two options with a usable episode',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }]), standings: allClear(KA), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'FEWER_THAN_TWO_OPTIONS', answers: { [KA]: 'after_better' } },
  },
  {
    id: 'different-bands', why: 'two and ten sessions, with a band edge at five: never compared',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS' },
  },
  {
    id: 'on-the-edge', why: 'five sessions with a band edge at five is in the band above, with ten',
    episodes: episodes([{ option: A, ...STRONG, sessions: 5 }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'days-band', why: 'one day and nine days from first to last session, with an edge at five days: never compared',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT, days: 9 }]), standings: allClear(KA, KB),
    values: { ...VALUES, bandEdges: { ...VALUES.bandEdges, days: [5] } }, arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS' },
  },
  {
    id: 'level-band', why: 'starting levels 2.4 and 2.6, with an edge at 2.5: never compared',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, bandEdges: { ...VALUES.bandEdges, startingLevel: [2.5] } }, arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS' },
  },
  {
    id: 'range-crosses-zero', why: 'A is a little higher than B, but the range of the difference reaches below zero',
    episodes: episodes([{ option: A, ...MODEST }, { option: B, ...FLAT }]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'beats-harmful-only', why: 'A beats a harmful B, but A\'s own answer is not "higher after", so a useless option is not named',
    episodes: episodes([{ option: A, ...MODEST }, { option: B, ...HARMFUL }]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'after_worse' } },
  },
  {
    id: 'must-beat-every-other', why: 'A beats B but not C, which is as strong: nothing is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]), standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'bands-disagree', why: 'A wins the short band and B the long one: neither is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'bands-agree', why: 'A wins both bands',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'past-limit-left-out', why: 'C would tie A, but C is past a limit: it is left out and mentioned, and A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC], comparedWith: [KB] },
  },
  {
    id: 'limit-not-slice-1', why: 'does_not_fit is not one of slice 1\'s statuses (its "does not fit" is past_limit), so the standing cannot be read',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'does_not_fit' } as unknown as OptionStanding }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KC], leftOutForLimit: [] },
  },
  {
    id: 'unconfirmed-blocks', why: 'B\'s heat or supervision limit is not confirmed: nothing is named until it is',
    episodes: TWO, standings: { [KA]: CLEAR, [KB]: { limit: 'confirm_first' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB] },
  },
  {
    id: 'missing-standing-blocks', why: 'no standing given for B is a missing input: nothing is named, and nothing is asked',
    episodes: TWO, standings: { [KA]: CLEAR }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KB] },
  },
  {
    id: 'unconfirmed-alone-in-band', why: 'an unconfirmed option with nothing to be compared with asks for no confirmation',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT, sessions: 10 }]),
    standings: { [KA]: CLEAR, [KB]: { limit: 'confirm_first' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS', confirm: [] },
  },
  {
    id: 'unconfirmed-beside-past-limit', why: 'in the long band C is unconfirmed beside D, past a limit: nothing there could be compared, so nothing is asked, and A is named in the short band',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG, sessions: 10 }, { option: option('drill-d'), ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'confirm_first' }, [optionKey(option('drill-d'))]: { limit: 'past_limit' } },
    values: twoBands([5]), arms: ARMS, want: { named: KA, abstain: null, confirm: [] },
  },
  {
    id: 'limit-unreadable', why: 'a limit value this module cannot read is never read as none: nothing is named, and the coach is not asked to confirm it',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'unreadable' } as unknown as OptionStanding }, values: VALUES, arms: ARMS,
    want: {
      named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KC], leftOutForLimit: [], bandNamed: { '0|0|0': null },
      comparable: { '0|0|0': [KA, KB] },
    },
  },
  {
    id: 'unreadable-alone-in-band', why: 'C, with no standing, is alone in the long band: nothing is named in the short band either',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG, sessions: 10 }]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KC], bandNamed: { '0|0|0': null, '1|0|0': null }, comparable: { '1|0|0': [] } },
  },
  {
    id: 'unreadable-before-fewer', why: 'one option only, with no standing: the missing input is the reason given first',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }]), standings: {}, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KA] },
  },
  {
    id: 'standing-empty', why: 'a standing with nothing in it cannot be read',
    episodes: TWO, standings: { [KA]: CLEAR, [KB]: {} as OptionStanding }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KB] },
  },
  {
    id: 'setting-unreadable', why: 'the setting standing of A\'s piece of work cannot be read, so A is not named',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'shown elsewhere' } as unknown as WorkSetting, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KA], bandSettings: { '0|0|0': { [KA]: null, [KB]: 'shown_elsewhere' } } },
  },
  {
    id: 'not-ordered-left-out', why: 'slice 1 could not read a limit on C, for an adult: C is not ordered, and A is named against B',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, confirm: [], unreadable: [], leftOutForLimit: [KC] },
  },
  {
    id: 'one-left-after-limit', why: 'B is past a limit, so nothing in the band is compared: both have a usable episode, so this is not "fewer than two options"',
    episodes: TWO, standings: { [KA]: CLEAR, [KB]: { limit: 'past_limit' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KB] },
  },
  {
    id: 'confirm-blocks-other-band', why: 'in the long band C is unconfirmed beside D: the short band would name A, but nothing is named anywhere',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG, sessions: 10 }, { option: DRILL_D, ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB, KD), [KC]: { limit: 'confirm_first' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KC], bandComparedWith: { '0|0|0': [], '1|0|0': [] } },
  },
  {
    id: 'practice-only-not-named', why: 'A\'s change was seen only where it was trained, and B\'s elsewhere',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'practice_only' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'setting-not-known-not-named', why: 'nobody knows where A\'s change was seen',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'not_known' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'practice-only-all-same', why: 'every compared option is practice-only, so the guard does not apply',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'practice_only' }, w2: { standing: 'practice_only' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'setting-mix', why: 'A\'s two pieces of work were seen elsewhere and only in practice: a mix is not known, so A is not named over B, seen elsewhere (App Overwatch, #3005 comment 8224226694)',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'practice_only' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'not_known', [KB]: 'shown_elsewhere' } } },
  },
  {
    id: 'setting-all-elsewhere', why: 'both of A\'s pieces of work were seen elsewhere, so A is shown elsewhere and named, though B was seen only in practice',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'practice_only' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, bandSettings: { '0|0|0': { [KA]: 'shown_elsewhere', [KB]: 'practice_only' } } },
  },
  {
    id: 'setting-all-practice', why: 'both of A\'s pieces of work were seen only in practice, and B elsewhere: A is practice-only and not named',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'practice_only' }, w2: { standing: 'practice_only' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'practice_only', [KB]: 'shown_elsewhere' } } },
  },
  {
    id: 'setting-mix-all-same', why: 'A\'s mix is not known, and so is B, but their pieces of work are not all one standing: a mix is never the same, so A is not named (App Overwatch, #3191 comment 8228030633)',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'practice_only' }, w3: { standing: 'not_known' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'not_known', [KB]: 'not_known' } } },
  },
  {
    id: 'setting-mix-not-known', why: 'A\'s two pieces of work were seen elsewhere and not known: that mix is not known too, so A is not named over B, seen elsewhere',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'not_known' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'not_known', [KB]: 'shown_elsewhere' } } },
  },
  {
    id: 'setting-mix-practice-not-known', why: 'A\'s two pieces of work were seen only in practice and not known: not known, so A is not named over B, seen only in practice',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'practice_only' }, w2: { standing: 'not_known' }, w3: { standing: 'practice_only' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'not_known', [KB]: 'practice_only' } } },
  },
  {
    id: 'setting-differs-between-bands', why: 'A was seen elsewhere in the short band and only in practice in the long one: the short band names A, the long band names nothing, so A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'practice_only' }, w4: { standing: 'shown_elsewhere' } }, values: twoBands([5]), arms: ARMS,
    want: {
      named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null },
      bandSettings: { '0|0|0': { [KA]: 'shown_elsewhere', [KB]: 'shown_elsewhere' }, '1|0|0': { [KA]: 'practice_only', [KB]: 'shown_elsewhere' } },
    },
  },
  {
    id: 'setting-same-within-band', why: 'every piece of work in the short band was seen only in practice, and those in the long band elsewhere: the short band\'s pieces are one standing, so A is named there. "In the band" (8228030633): the long band\'s standing does not count',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), settings: { w1: { standing: 'practice_only' }, w2: { standing: 'practice_only' }, w3: { standing: 'shown_elsewhere' }, w4: { standing: 'shown_elsewhere' } }, values: twoBands([5]), arms: ARMS,
    want: {
      named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null },
      bandSettings: { '0|0|0': { [KA]: 'practice_only', [KB]: 'practice_only' }, '1|0|0': { [KA]: 'shown_elsewhere', [KB]: 'shown_elsewhere' } },
    },
  },
  {
    id: 'not-known-alone-in-band', why: 'A, not known, alone in the long band and B, seen elsewhere, alone in the short one; then B\'s second piece, not known, joins A in the long band. Its pieces are all not known, but B\'s other piece is known, so not known is not the same and nothing is named (App Overwatch, #3005 comment 8229971673)',
    episodes: episodes([{ option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 2 }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    settings: { w1: { standing: 'not_known' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'not_known' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'not-known-all-two-bands', why: 'every piece of work in both bands not known: nothing compared anywhere is known, so not known is the same, and A, leading in both, is named (8229971673)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    settings: { w1: { standing: 'not_known' }, w2: { standing: 'not_known' }, w3: { standing: 'not_known' }, w4: { standing: 'not_known' } }, values: twoBands([5]), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': KA } },
  },
  {
    id: 'known-piece-in-other-band', why: 'the long band\'s pieces are all not known and A leads there, but A\'s piece in the short band was seen elsewhere: something compared is known, so not known is not the same and nothing is named (8229971673)',
    episodes: episodes([{ option: A, ...FLAT }, { option: B, ...FLAT }, { option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'not_known' }, w3: { standing: 'not_known' }, w4: { standing: 'not_known' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'not-known-out-option-known', why: 'A and B not known; C seen elsewhere but past a limit, so not compared: nothing compared is known, and A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]), standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } },
    settings: { w1: { standing: 'not_known' }, w2: { standing: 'not_known' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC] },
  },
  {
    id: 'not-known-unusable-known', why: 'A and B not known; A\'s unusable episode seen elsewhere is used for nothing (4.1), so nothing usable is known, and A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG, confounded: true }]), standings: allClear(KA, KB),
    settings: { w1: { standing: 'not_known' }, w2: { standing: 'not_known' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'not-known-other-kind-known', why: 'drills A and B not known; a workout seen elsewhere is another kind, never compared with drills, so A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: W, ...FLAT }]), standings: allClear(KA, KB, KW),
    settings: { w1: { standing: 'not_known' }, w2: { standing: 'not_known' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'bands-disagree-fifth-elsewhere', why: 'A leads the short band, and B the long one, where B has a second piece of work, seen elsewhere: the bands disagree',
    episodes: crossed({ option: B, ...STRONG, sessions: 10 }), standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'bands-disagree-fifth-not-known', why: 'the same with B\'s second long piece not known: B cannot be named in the long band, but it still leads there by its numbers, so the bands still disagree and A is not named (8228030633)',
    episodes: crossed({ option: B, ...STRONG, sessions: 10 }), standings: allClear(KA, KB),
    settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'shown_elsewhere' }, w4: { standing: 'shown_elsewhere' }, w5: { standing: 'not_known' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', bandSettings: { '1|0|0': { [KA]: 'shown_elsewhere', [KB]: 'not_known' } } },
  },
  {
    id: 'bands-disagree-long-not-known', why: 'B\'s one long piece is not known: B leads the long band by its numbers, so the bands disagree, though B cannot be named there',
    episodes: crossed(), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'shown_elsewhere' }, w4: { standing: 'not_known' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'bands-disagree-long-practice', why: 'B\'s one long piece was seen only in practice: B still leads the long band by its numbers, so the bands disagree',
    episodes: crossed(), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' }, w3: { standing: 'shown_elsewhere' }, w4: { standing: 'practice_only' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'bands-disagree-long-ruling-c', why: 'ruling C abstains on B\'s long piece, its baseline already rising: B is not known there but leads by its numbers, before ruling C\'s abstention, so the bands disagree',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...RISING, sessions: 10 }]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', episodeAnswers: { w4: 'not_known' } },
  },
  {
    id: 'bands-no-episode-bar', why: 'the crossed bands with no ruling C values for episodes: every answer is not known, so no band has a leader. Only ruling C\'s abstention is set aside, not its missing values, so nothing is named and the bands do not disagree',
    episodes: crossed(), standings: allClear(KA, KB), values: { ...twoBands([5]), episodeBar: null }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'bands-disagree-per-session-shown', why: 'the crossed bands under (d) with a smallest change of 0.6: B\'s long-band change per session is little change, but its answer, which is (c)\'s under every order arm, is higher after. The leader is read from that answer, as naming is, so the bands still disagree',
    episodes: crossed(), standings: allClear(KA, KB), values: { ...twoBands([5]), smallestChange: 0.6 }, arms: { ...ARMS, order: 'per_session' },
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'practice-and-not-known-three', why: 'three options: A and C seen only in practice, B not known. The pieces of work are not all one standing, so A, practice-only, is not named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }]), standings: allClear(KA, KB, KC),
    settings: { w1: { standing: 'practice_only' }, w2: { standing: 'not_known' }, w3: { standing: 'practice_only' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandSettings: { '0|0|0': { [KA]: 'practice_only', [KB]: 'not_known', [KC]: 'practice_only' } } },
  },
  {
    id: 'too-few-episodes', why: 'at least two episodes each: B has one, so the band names nothing',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES' },
  },
  {
    id: 'least-one-names-the-larger', why: 'A twice at +2.0, B once at +3.4, C twice at 0: with a least of one, B is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, before: [1, 2, 1, 2, 1], after: [5, 5, 5, 4, 5] }, { option: C, ...FLAT }, { option: C, ...FLAT }]),
    standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS, want: { named: KB, abstain: null },
  },
  {
    id: 'least-two-names-none', why: 'the same with a least of two: B is short, so A, the option tried more often, does not win by habit',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, before: [1, 2, 1, 2, 1], after: [5, 5, 5, 4, 5] }, { option: C, ...FLAT }, { option: C, ...FLAT }]),
    standings: allClear(KA, KB, KC), values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES', bandNamed: { '0|0|0': null } },
  },
  {
    id: 'too-few-blocks-other-band', why: 'the short band would name A over C, but in the long band B, once, is short: nothing is named anywhere, so A does not win by habit',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: C, ...FLAT }, { option: C, ...FLAT },
      { option: A, ...FLAT, sessions: 10 }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 },
    ]),
    standings: allClear(KA, KB, KC), values: { ...twoBands([5]), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'disagree-before-too-few', why: 'A is named in the short band and B in the middle one, and the long band is short: the bands disagreeing is the reason given first',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT },
      { option: B, ...STRONG, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }, { option: A, ...FLAT, sessions: 10 }, { option: A, ...FLAT, sessions: 10 },
      { option: C, ...STRONG, sessions: 30 }, { option: DRILL_D, ...FLAT, sessions: 30 }, { option: DRILL_D, ...FLAT, sessions: 30 },
    ]),
    standings: allClear(KA, KB, KC, KD), values: { ...twoBands([5, 20]), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', bandNamed: { '0|0|0': null, '1|0|0': null, '2|0|0': null } },
  },
  {
    id: 'not-known-still-beaten', why: 'B\'s answer is not known (its baseline was rising), but its change is as large as A\'s: A does not beat every other option, so nothing is named (4.3)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...RISING }, { option: C, ...FLAT }]), standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'not_known', [KC]: 'either_way' } },
  },
  {
    id: 'not-known-beaten', why: 'B\'s answer is not known and its change is 0: A beats it and C, and is named compared with both',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, before: [1, 2, 3, 4, 5], after: [3, 3, 3, 3, 3] }, { option: C, ...FLAT }]),
    standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'not_known', [KC]: 'either_way' }, comparedWith: [KB, KC] },
  },
  {
    id: 'standing-setting-no-limit', why: 'B\'s standing has a setting, which is read per piece of work, and no limit: a limit that cannot be read is never read as none (section 6)',
    episodes: TWO, standings: { [KA]: CLEAR, [KB]: { setting: 'shown_elsewhere' } as unknown as OptionStanding }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KB] },
  },
  {
    id: 'work-setting-missing', why: 'B\'s piece of work has no setting standing: it is not taken as not known',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KB] },
  },
  {
    id: 'work-setting-missing-second', why: 'B\'s first piece of work has a setting standing and its second has none: B is still a missing input',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT }]), standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KB], bandSettings: { '0|0|0': { [KA]: 'shown_elsewhere', [KB]: null } } },
  },
  {
    id: 'past-limit-setting-missing', why: 'C is past a limit that can be read and its piece of work has no setting standing: nothing is named, and C is still listed as past a limit (section 6; section 8, row 9)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } }, settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KC], leftOutForLimit: [KC], comparable: { '0|0|0': [KA, KB] } },
  },
  {
    id: 'confirm-first-setting-missing', why: 'C has a limit to confirm and its piece of work has no setting standing: a missing input, so the coach is not asked to confirm it',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'confirm_first' } }, settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [KC], leftOutForLimit: [], comparable: { '0|0|0': [KA, KB] } },
  },
  {
    id: 'unusable-needs-no-setting', why: 'A\'s second episode and C\'s one are confounded, their pieces of work have no setting standing and C no limit: an unusable episode is used for nothing else (4.1), so A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG, confounded: true }, { option: C, ...STRONG, confounded: true }]),
    standings: allClear(KA, KB), settings: { w1: { standing: 'shown_elsewhere' }, w2: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, unreadable: [], comparedWith: [KB] },
  },
  {
    id: 'worse-below-smallest-change', why: 'B\'s whole range is below minus the smallest change, so it is worse after, not little change (3.2: smaller, in both directions)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...HARMFUL }]), standings: allClear(KA, KB), values: { ...VALUES, smallestChange: 1 }, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'after_worse' } },
  },
  {
    id: 'wider-pools-left-out', why: 'under the wider range, C\'s scatter counts though C is past a limit: the scatter is over all this athlete\'s options, so A\'s range is wide and nothing is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }, { option: C, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } }, values: VALUES, arms: { ...ARMS, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC] },
  },
  {
    id: 'bands-in-order-of-days', why: 'two bands on days, the longer work first: bands are listed by sessions, then days, then starting level',
    episodes: episodes([{ option: A, ...STRONG, sessions: 2, days: 9 }, { option: B, ...FLAT, sessions: 2, days: 9 }, { option: A, ...STRONG }, { option: B, ...FLAT }]),
    standings: allClear(KA, KB), values: { ...VALUES, bandEdges: { ...VALUES.bandEdges, days: [5] } }, arms: ARMS,
    want: { named: KA, abstain: null, bandOrder: ['0|0|0', '0|1|0'], episodeBands: { w1: '0|1|0', w3: '0|0|0' } },
  },
  {
    id: 'bands-in-order-of-level', why: 'A at a starting level of 4.2 first, then B at 2.4, then C over longer days: listed by sessions, then days, then starting level',
    episodes: episodes([{ option: A, before: [4, 4, 4, 4, 5], after: [5, 5, 5, 5, 5] }, { option: B, ...STRONG }, { option: C, ...STRONG, sessions: 2, days: 9 }]),
    standings: allClear(KA, KB, KC), values: { ...VALUES, bandEdges: { ...VALUES.bandEdges, days: [5], startingLevel: [3.5] } }, arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS', bandOrder: ['0|0|0', '0|0|1', '0|1|0'] },
  },
  {
    id: 'bands-ordered-as-numbers', why: 'ten sessions edges: band 2 is listed before band 10, as numbers, not as text',
    episodes: episodes([{ option: B, ...STRONG, sessions: 12 }, { option: A, ...STRONG }]),
    standings: allClear(KA, KB), values: twoBands([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS', bandOrder: ['2|0|0', '10|0|0'] },
  },
  {
    id: 'versions-are-options', why: 'two versions of one drill are two options (4.1: kind, lineage, version and demand level)',
    episodes: episodes([{ option: A, ...STRONG }, { option: { ...A, version: 2 }, ...FLAT }]),
    standings: allClear(KA, optionKey({ ...A, version: 2 })), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, comparedWith: [optionKey({ ...A, version: 2 })] },
  },
  {
    id: 'levels-are-options', why: 'one drill at two demand levels is two options (section 5, step 1 offers the next demand level as its own)',
    episodes: episodes([{ option: A, ...STRONG }, { option: { ...A, demandLevel: 'B' }, ...FLAT }]),
    standings: allClear(KA, optionKey({ ...A, demandLevel: 'B' })), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, comparedWith: [optionKey({ ...A, demandLevel: 'B' })] },
  },
  {
    id: 'unreadable-in-order', why: 'B\'s episode first, then A\'s, neither with a standing: the options that cannot be read are listed sorted',
    episodes: episodes([{ option: B, ...FLAT }, { option: A, ...STRONG }]), standings: {}, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KA, KB] },
  },
  {
    id: 'sessions-not-days-band', why: 'A held 4 sessions on 2 days: sessions are counted, not days (4.1, "two sessions on one day count as two"), so with an edge at 3 A and B are in different bands',
    episodes: episodes([{ option: A, ...STRONG, sessions: 4, days: 1 }, { option: B, ...FLAT }]),
    standings: allClear(KA, KB), values: twoBands([3]), arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS', bandOrder: ['0|0|0', '1|0|0'], episodeBands: { w1: '1|0|0', w2: '0|0|0' } },
  },
  {
    id: 'per-session-counts-sessions', why: 'per session: A rose by 2.0 over 4 sessions on 2 days (0.5 a session), B by 2.0 over 2 (1.0); spread 0.3 on 16 df, variances 0.3 x 0.4 / 16 and / 4, so B - A has low 0.1619 and B is named',
    episodes: episodes([{ option: A, ...STRONG, sessions: 4, days: 1 }, { option: B, ...STRONG }]),
    standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, order: 'per_session' },
    want: { named: KB, abstain: null, lows: [[KB, KA, 0.16191107986834]] },
  },
  {
    id: 'confirm-in-order', why: 'C to confirm in the short band and B in the long one: the list to confirm is sorted by option',
    episodes: episodes([
      { option: A, ...STRONG }, { option: C, ...FLAT },
      { option: A, ...STRONG, sessions: 10 }, { option: B, ...FLAT, sessions: 10 },
    ]),
    standings: { [KA]: CLEAR, [KB]: { limit: 'confirm_first' }, [KC]: { limit: 'confirm_first' } },
    values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB, KC].sort() },
  },
  {
    id: 'kinds-never-ordered', why: 'a drill and a workout are never ordered against each other (section 5, step 3): among drills, A is alone',
    episodes: episodes([{ option: A, ...STRONG }, { option: W, ...FLAT }]), standings: allClear(KA, KW), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'FEWER_THAN_TWO_OPTIONS', comparable: { '0|0|0': [KA] }, episodeAnswers: { w1: 'after_better' } },
  },
  {
    id: 'kinds-never-ordered-workout', why: 'the same episodes, ordering workouts: W is alone',
    episodes: episodes([{ option: A, ...STRONG }, { option: W, ...FLAT }]), standings: allClear(KA, KW), values: VALUES, arms: ARMS, kind: 'workout',
    want: { named: null, abstain: 'FEWER_THAN_TWO_OPTIONS', comparable: { '0|0|0': [KW] }, episodeAnswers: { w2: 'either_way' } },
  },
  {
    id: 'kinds-other-unreadable', why: 'ordering drills, a workout with no standing is not read: it is never compared, so it does not stop the drills',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: W, ...FLAT }]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, unreadable: [], comparedWith: [KB] },
  },
  {
    id: 'kinds-bands-of-kind-only', why: 'a workout alone in the long band: ordering drills, the bands are the drills\' own, so there is no long band',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: W, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB, KW),
    values: twoBands([5]), arms: ARMS,
    want: { named: KA, abstain: null, bandOrder: ['0|0|0'] },
  },
  {
    id: 'spread-includes-unreadable-other-kind', why: 'a workout with no standing is never compared, but its scatter is in the spread: 1.8, so A does not clear B',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: W, before: [1, 5, 1, 5, 1], after: [5, 1, 5, 1, 5] }]),
    standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', unreadable: [] },
  },
  {
    id: 'wider-pools-unreadable-other-kind', why: 'a workout with no standing, tried twice (2.6 and 0): its scatter, 3.38 on one degree, is the wider range for A and B, so A does not clear B',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: W, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5] }, { option: W, ...FLAT }]),
    standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', unreadable: [] },
  },
  {
    id: 'spread-includes-left-out', why: 'C is past a limit, but its scatter is in the spread (4.3, "all the athlete\'s usable episodes"): spread 1.8, so A does not clear B',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, before: [1, 5, 1, 5, 1], after: [5, 1, 5, 1, 5] }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC] },
  },
  {
    id: 'confirm-once', why: 'C to confirm in both bands is listed once',
    episodes: episodes([
      { option: A, ...STRONG }, { option: C, ...FLAT },
      { option: A, ...STRONG, sessions: 10 }, { option: C, ...FLAT, sessions: 10 },
    ]),
    standings: { [KA]: CLEAR, [KC]: { limit: 'confirm_first' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KC] },
  },
  {
    id: 'too-few-band-names-nothing', why: 'the long band would name C over A, beside B, once, which is short: it names nothing, so the bands cannot disagree, and the reason is too few episodes',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: C, ...FLAT }, { option: C, ...FLAT },
      { option: C, ...STRONG, sessions: 10 }, { option: C, ...STRONG, sessions: 10 }, { option: A, ...FLAT, sessions: 10 },
      { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 },
    ]),
    standings: allClear(KA, KB, KC), values: { ...twoBands([5]), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'too-few-one-comparable', why: 'in the long band C, once, is short, but D is past a limit, so nothing there could be compared: A is named in the short band',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT },
      { option: C, ...STRONG, sessions: 10 }, { option: DRILL_D, ...FLAT, sessions: 10 },
    ]),
    standings: { ...allClear(KA, KB, KC), [KD]: { limit: 'past_limit' } }, values: { ...twoBands([5]), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KD] },
  },
  {
    id: 'too-few-out-not-counted', why: 'C, once and past a limit, is out, so it does not make the band short: A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } }, values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC] },
  },
  {
    id: 'settings-out-not-counted', why: 'A and B are practice-only, C, shown elsewhere, is past a limit: the compared options share one setting, so A is named',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit' } },
    settings: { w1: { standing: 'practice_only' }, w2: { standing: 'practice_only' }, w3: { standing: 'shown_elsewhere' } }, values: VALUES, arms: ARMS, want: { named: KA, abstain: null, leftOutForLimit: [KC] },
  },
  {
    id: 'unconfirmed-and-too-few', why: 'B is short and its limit is not confirmed: the limit is asked first',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]),
    standings: { [KA]: CLEAR, [KB]: { limit: 'confirm_first' } }, values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB] },
  },
  {
    id: 'enough-episodes', why: 'two episodes each',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'little-change', why: 'with a smallest change of 1, B\'s whole range is inside it; A\'s is not',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, smallestChange: 1 }, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'little_change' } },
  },
  {
    id: 'improved-after-needs-ruling-c', why: 'C is higher after (answer 4), but the dual criterion finds no effect, so it is not "Improved after"; A beats both',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, before: [2, 2, 2, 2, 3], after: [3, 3, 3, 3, 3] }]),
    standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'either_way', [KC]: 'after_better' }, improvedAfter: { w1: true, w2: false, w3: false } },
  },
  {
    id: 'scatter-simple', why: 'A\'s two episodes differ widely; the simple range does not see it, and A is named',
    episodes: SCATTER, standings: allClear(KA, KB), values: VALUES, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'scatter-wider', why: 'the wider range sees the scatter between A\'s episodes, and nothing is named',
    episodes: SCATTER, standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' } },
  },
  {
    id: 'order-difference', why: '(c): A\'s change of 2 over ten sessions beats B\'s 0.6 in one',
    episodes: PER_SESSION, standings: allClear(KA, KB), values: VALUES, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'order-per-session', why: '(d): per session, A gives 0.2 and B 0.6, so A is not named, and B does not clear the range',
    episodes: PER_SESSION, standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, order: 'per_session' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'after_better' } },
  },
  {
    id: 'order-difference-unequal-counts', why: '(c): A once with 2.0 beats B four times with 1.0',
    episodes: PULL, standings: allClear(KA, KB), values: VALUES, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'order-pulled', why: '(e), K0 of 2: A pulls to 2/3, and B, four times at 1.0, to 2/3 as well: no difference',
    episodes: PULL, standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, order: 'pulled', pull: 2 },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'after_better' } },
  },
  {
    id: 'near-zero-above', why: 'A from 2.4 to 3.6 against no change: the low of the difference is 0.0419, just above zero',
    episodes: nearZero([2, 3, 4, 4, 5]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, lows: [[KA, KB, 0.041911783637]] },
  },
  {
    id: 'near-zero-below', why: 'A from 2.4 to 3.4: answer 4, but the low of the difference is -0.0180, just below zero',
    episodes: nearZero([2, 3, 4, 4, 4]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' }, lows: [[KA, KB, -0.018016373036]] },
  },
  {
    id: 'near-zero-below-with-unusable', why: 'the same with C called confounded, its readings all 3: an unusable episode is used for nothing (4.1), not even the spread, so the low is still -0.0180',
    episodes: episodes([{ option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 4, 4, 4] }, { option: B, ...FLAT }, { option: C, before: [3, 3, 3, 3, 3], after: [3, 3, 3, 3, 3], confounded: true }]),
    standings: allClear(KA, KB, KC), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' }, unreadable: [], lows: [[KA, KB, -0.018016373036]] },
  },
  {
    id: 'wider-with-unusable', why: 'the same under the wider range, with C tried twice and called confounded both times: its scatter is not pooled either',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 4, 4, 4] }, { option: B, ...FLAT },
      { option: C, ...STRONG, confounded: true }, { option: C, ...HARMFUL, confounded: true },
    ]),
    standings: allClear(KA, KB, KC), values: VALUES, arms: { ...ARMS, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' }, lows: [[KA, KB, -0.018016373036]] },
  },
  {
    id: 'little-change-not-named', why: 'smallest change 2: A from 2.4 to 3.4, range 0.395 to 1.605, is little change, so it is not named though it clears B, which fell by 1',
    episodes: episodes([{ option: A, before: [2, 3, 2, 3, 2], after: [3, 3, 4, 3, 4] }, { option: B, before: [3, 4, 3, 4, 3], after: [2, 3, 2, 3, 2] }]),
    standings: allClear(KA, KB), values: { ...VALUES, smallestChange: 2 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'little_change', [KB]: 'little_change' } },
  },
  {
    id: 'either-way-below-zero', why: 'B falls by 0.2, range -0.805 to 0.405: it crosses zero, so either way, not worse (3.2, row 3: "the whole range")',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, before: [3, 2, 3, 2, 3], after: [2, 2, 3, 2, 3] }]),
    standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'either_way' }, episodeAnswers: { w2: 'either_way' } },
  },
  {
    id: 'energy-all-not-known', why: 'energy, every piece of work with its setting not known (8191315834): one setting for all, so the guard does nothing and A is named',
    episodes: TWO, standings: allClear(KA, KB), settings: { w1: { standing: 'not_known' }, w2: { standing: 'not_known' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'allowance-one', why: 'A from 2.4 to 3.8 is named with an allowance of 1',
    episodes: nearZero([2, 4, 4, 4, 5]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, lows: [[KA, KB, 0.268538060447]] },
  },
  {
    id: 'allowance-two', why: 'the same with an allowance of 2: the variance doubles and the low falls below zero',
    episodes: nearZero([2, 4, 4, 4, 5]), standings: allClear(KA, KB), values: { ...VALUES, allowance: 2 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', lows: [[KA, KB, -0.200128820225]] },
  },
  {
    id: 'confidence-90', why: 'A from 2.4 to 3.4 by another path is named at 90%',
    episodes: nearZero([3, 3, 3, 4, 4]), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, lows: [[KA, KB, 0.144695168574]] },
  },
  {
    id: 'confidence-95', why: 'the same at 95%: the t multiple grows and the low falls below zero',
    episodes: nearZero([3, 3, 3, 4, 4]), standings: allClear(KA, KB), values: { ...VALUES, confidence: 0.95 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', lows: [[KA, KB, -0.038537257223]] },
  },
  {
    id: 'decrease-named', why: 'a target better when it falls: A falls by 2.0 and is named',
    episodes: episodes([{ option: A, ...HARMFUL }, { option: B, ...FLAT }], { better: 'decrease' }), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'either_way' } },
  },
  {
    id: 'decrease-baseline-improving', why: 'better when it falls, and A\'s baseline was already falling: ruling C abstains, so A is not known',
    episodes: episodes([{ option: A, before: [3, 4, 1, 3, 1], after: [1, 2, 1, 2, 1] }, { option: B, ...FLAT }], { better: 'decrease' }), standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'either_way' } },
  },
  {
    id: 'policy-six-points', why: 'ruling C values that need six readings a side: every episode is insufficient evidence, so nothing is known',
    episodes: TWO, standings: allClear(KA, KB),
    values: { ...VALUES, episodeBar: { singleCasePolicy: { ...POLICY, minimumBaselineObservations: 6, minimumTreatmentObservations: 6 }, dualCriterionRule: RULE } }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' }, improvedAfter: { w1: false, w2: false } },
  },
  {
    id: 'shares-ninths', why: 'coach-observed shares of 1/9, 4/9 and 2/9, each the same within its five: the spread is zero, not a rounding crumb',
    episodes: episodes([{ option: A, before: Array(5).fill(1 / 9), after: Array(5).fill(4 / 9) }, { option: B, before: Array(5).fill(2 / 9), after: Array(5).fill(2 / 9) }], { kind: 'behaviour' }),
    standings: allClear(KA, KB), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' }, improvedAfter: { w1: false, w2: false } },
  },
  {
    id: 'per-session-wider', why: '(d) with the wider range: A rose 2.6 and 0 over two sessions each, per-session 1.3 and 0, and B 0 and 0; the scatter of the changes times sum(1/n^2) / m^2 rules and nothing is named',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5] }, { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] },
      { option: B, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] }, { option: B, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] },
    ]), standings: allClear(KA, KB), values: VALUES, arms: { order: 'per_session', pull: null, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' } },
  },
  {
    id: 'per-session-wider-unequal-sessions', why: '(d) with the wider range: A over 2 sessions and B over 1 both take the scatter of the changes, 0.13 on 2 df, times sum(1/n^2) / m^2, as under (c), since it and the simple figure are scaled alike; B is not named. The per-session values\' scatter gave A the scatter and B the simple figure (was mixed-figures-smaller-df, low -0.1563073725)',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2], sessions: 2 }, { option: A, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3], sessions: 2 },
      { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3], sessions: 1 }, { option: B, before: [2, 3, 2, 3, 2], after: [3, 4, 3, 4, 3], sessions: 1 },
    ]), standings: allClear(KA, KB), values: VALUES, arms: { order: 'per_session', pull: null, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'after_better' }, lows: [[KB, KA, -0.1823239501]] },
  },
  {
    id: 'per-session-wider-long-work', why: 'LOW 3 of #3191 comment 8228029625, edge at 5: A up 2.6 and 1.2 and B up 0 and 0.8 over one session each, C up 1.4, 0, 1.4 and 0 over twelve. The scatter of the changes, 0.652 on 5 df, rules in the short band as under (c), so A less B has low -0.1271 and nothing is named. The per-session values\' scatter, narrowed by C\'s, gave a low of 0.4672 and named A',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5], sessions: 1 }, { option: A, before: [2, 3, 2, 3, 2], after: [3, 4, 3, 4, 4], sessions: 1 },
      { option: B, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2], sessions: 1 }, { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 4, 3], sessions: 1 },
      ...[[4, 4, 3, 4, 4], [2, 3, 2, 3, 2], [4, 4, 3, 4, 4], [2, 3, 2, 3, 2]].map((after) => ({ option: C, before: [2, 3, 2, 3, 2], after, sessions: 12 })),
    ]), standings: allClear(KA, KB, KC), values: twoBands([5]), arms: { order: 'per_session', pull: null, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandNamed: { '0|0|0': null, '1|0|0': null }, lows: [[KA, KB, -0.1270813764]] },
  },
  {
    id: 'per-session-wider-mixed-sessions', why: '(d) with the wider range, one option over pieces of unequal sessions: A rose 2.6 over 2 sessions and 0 over 4, B 0 and 0 over 2 each. A\'s per-session fit through zero is 0.26 a session, so the scatter round it, 5.408 on 1 df, and B\'s none on 1, is 2.704 on 2 df (App Overwatch, #3242 comment 8275103378), times (1/4 + 1/16) / 4 for A and (1/4 + 1/4) / 4 for B; A less B, 0.65, has low -1.5140 and nothing is named. Round A\'s average change it was 1.69 on 2 df, low -1.0608256317',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5], sessions: 2 }, { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2], sessions: 4 },
      { option: B, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2], sessions: 2 }, { option: B, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2], sessions: 2 },
    ]), standings: allClear(KA, KB), values: VALUES, arms: { order: 'per_session', pull: null, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' }, lows: [[KA, KB, -1.5140422702]] },
  },
  {
    id: 'little-change-first', why: 'smallest change 1.5: A rose 0.6 and its whole range is inside plus or minus 1.5, so its answer is 2, not 4; 3.2, "the first line that fits wins"',
    episodes: episodes([{ option: A, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3] }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, smallestChange: 1.5 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'little_change', [KB]: 'little_change' } },
  },
  {
    id: 'little-change-edge-out', why: 'smallest change 1.1: A\'s range, 0.076 to 1.124, reaches past 1.1, so it is not little change, and it is above zero',
    episodes: episodes([{ option: A, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3] }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, smallestChange: 1.1 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'little_change' } },
  },
  {
    id: 'wider-per-option-and-band', why: 'A rose 2.0 twice in the short band and 0 twice in the long one: the scatter is pooled per option and band, so it is zero, and A is named in the short band',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT },
      { option: A, ...FLAT, sessions: 10 }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }, { option: B, ...FLAT, sessions: 10 },
    ]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: { order: 'difference', pull: null, range: 'wider' },
    want: { named: KA, abstain: null, lows: [[KA, KB, 1.421836928433]] },
  },
  {
    id: 'pulled-wider-in-use', why: '(e) with the wider range in use: A rose 2.0 and 0, so its scatter between episodes is larger than the simple figure',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...FLAT }, { option: B, ...FLAT }, { option: B, ...MODEST }]),
    standings: allClear(KA, KB), values: VALUES, arms: { order: 'pulled', pull: 2, range: 'wider' },
    want: {
      named: null, abstain: 'NO_CLEAR_DIFFERENCE', lows: [[KA, KB, -1.088906345363]],
      episodeAnswers: { w1: 'either_way', w2: 'either_way', w3: 'either_way', w4: 'either_way' },
    },
  },
  {
    id: 'pulled-wider', why: '(e) with the wider range: B\'s four changes are all 1.0, so the scatter is zero and the simple figure stands; still no difference',
    episodes: PULL, standings: allClear(KA, KB), values: VALUES, arms: { order: 'pulled', pull: 2, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'difference-low-exactly-zero', why: 'named-clear with an allowance of 5.467869499324458: the low of A less B is exactly 0, which is not above zero, so nothing is named (R3191-01)',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, allowance: 5.467869499324458 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' }, lows: [[KA, KB, 0]] },
  },
  {
    id: 'high-exactly-zero', why: 'A falls by 2 against no change, with an allowance of 10.935738998648915: A\'s high is exactly 0, which is not below zero, so A is either way, not worse after (R3191-04)',
    episodes: episodes([{ option: A, ...HARMFUL }, { option: B, ...FLAT }]), standings: allClear(KA, KB), values: { ...VALUES, allowance: 10.935738998648915 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' } },
  },
  {
    id: 'own-low-exactly-zero', why: 'named-clear with an allowance of 10.935738998648915: A\'s own low is exactly 0, which is not above zero, so A is either way, not higher after',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, allowance: 10.935738998648915 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' } },
  },
  {
    id: 'little-change-high-on-edge', why: 'named-clear with the smallest change at A\'s own high, 2.604791846283622: A\'s range is not inside it, so A is higher after and named; B is little change (R3191-04)',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, smallestChange: 2.604791846283622 }, arms: ARMS,
    want: { named: KA, abstain: null, answers: { [KA]: 'after_better', [KB]: 'little_change' } },
  },
  {
    id: 'little-change-low-on-edge', why: 'A falls by 0.2, with the smallest change at minus its own low, 0.8983534705110792: A\'s range is not inside it, so A is either way, not little change; B is little change',
    episodes: episodes([{ option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 1] }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, smallestChange: 0.8983534705110792 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'little_change' } },
  },
  {
    id: 'per-session-allowance', why: '(d) with an allowance of 2: near-zero-above\'s low falls below zero once the allowance is in the order figure, so nothing is named',
    episodes: nearZero([2, 3, 4, 4, 5]), standings: allClear(KA, KB), values: { ...VALUES, allowance: 2 }, arms: { ...ARMS, order: 'per_session' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' } },
  },
  {
    id: 'pulled-allowance', why: '(e), K0 of 1, with an allowance of 2: near-zero-above\'s low falls below zero once the allowance is in the order figure, so nothing is named',
    episodes: nearZero([2, 3, 4, 4, 5]), standings: allClear(KA, KB), values: { ...VALUES, allowance: 2 }, arms: { ...ARMS, order: 'pulled', pull: 1 },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'after_better', [KB]: 'either_way' } },
  },
  {
    id: 'least-counted-in-band', why: 'a least of two: B has one episode in the short band and one in the long, so the short band is short, though B has two in all (4.3, "of each option in the band")',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...STRONG }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    values: { ...twoBands([5]), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES' },
  },
  {
    id: 'pull-counts-band-only', why: '(e), K0 of 3, allowance 8: A is once in the short band and three times in the long; its short-band average is pulled with m = 1, so the low of A less B is below zero',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, ...Array.from({ length: 3 }, () => ({ option: A, ...STRONG, sessions: 10 }))]), standings: allClear(KA, KB),
    values: { ...twoBands([5]), allowance: 8 }, arms: { ...ARMS, order: 'pulled', pull: 3 },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', bandNamed: { '0|0|0': null, '1|0|0': null } },
  },
  {
    id: 'days-first-to-last', why: 'A two days and B one day from first to last session, with an edge at three days: both are in the lower band, and A is named',
    episodes: episodes([{ option: A, ...STRONG, days: 2 }, { option: B, ...FLAT, days: 1 }]), standings: allClear(KA, KB),
    values: { ...VALUES, bandEdges: { ...VALUES.bandEdges, days: [3] } }, arms: ARMS,
    want: { named: KA, abstain: null, episodeBands: { w1: '0|0|0', w2: '0|0|0' } },
  },
  {
    id: 'ruling-c-in-its-own-band', why: 'ruling C abstains on A\'s long-band episode only: A is not known in the long band, and is still named from the short band (4.3, "in the same band")',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...RISING, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), values: twoBands([5]), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null }, episodeAnswers: { w1: 'after_better', w3: 'not_known' } },
  },
  {
    id: 'unreadable-before-confirm', why: 'C has no standing and B a limit to confirm: the missing input is the reason given, and B is still listed to confirm',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { [KA]: CLEAR, [KB]: { limit: 'confirm_first' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', confirm: [KB], unreadable: [KC] },
  },
  // Round 2 (#3191 comment 8232384674): every input of the two outside reviews of round 1, C2-02 (8232384123) and
  // R2-01 to R2-04 (8231914984), one case each. Short is 2 sessions and long 10, with an edge at 5 unless said.
  {
    id: 'leader-beside-ruling-c-rival', why: 'ruling C abstains on A\'s long piece, a rival of B there: B still leads the long band by its numbers, and A the short one, so the bands disagree (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, before: [1, 2, 3, 4, 5], after: [3, 2, 3, 3, 2], sessions: 10 }, { option: B, ...STRONG, sessions: 10 }]),
    standings: allClear(KA, KB), values: review(), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', episodeAnswers: { w3: 'not_known' } },
  },
  {
    id: 'leaders-first-and-third-band', why: 'edges at 5 and 10 sessions: A leads at 2 sessions, no one at 6, and B at 12. Every band\'s leader is set against every other\'s, so the bands disagree (C2-02)',
    episodes: episodes([
      { option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 6 }, { option: B, ...FLAT, sessions: 6 },
      { option: A, ...FLAT, sessions: 12 }, { option: B, ...STRONG, sessions: 12 },
    ]),
    standings: allClear(KA, KB), values: review([5, 10]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', episodeBands: { w1: '0|0|0', w3: '1|0|0', w5: '2|0|0' } },
  },
  {
    id: 'ruling-c-on-one-of-two', why: 'ruling C abstains on one of B\'s two long pieces: B still leads the long band by its numbers, so the bands disagree (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...RISING, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }]),
    standings: allClear(KA, KB), values: review(), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', episodeAnswers: { w4: 'not_known' } },
  },
  {
    id: 'practice-only-is-known', why: 'A and B not known in the short band; B\'s long piece, seen only in practice, is a known word, so not known is not the same and nothing is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    settings: marks('not_known', 'not_known', 'practice_only'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'mix-is-known', why: 'as practice-only-is-known, with B twice in the long band, seen elsewhere and not known: a known piece in a mix is known, so nothing is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]), standings: allClear(KA, KB),
    settings: marks('not_known', 'not_known', 'shown_elsewhere', 'not_known'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'ruling-c-piece-is-known', why: 'as practice-only-is-known, with B\'s long piece seen elsewhere and ruling C abstaining on it: it is still usable and known, so nothing is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, before: [1, 2, 3, 4, 5], after: [3, 2, 3, 3, 2], sessions: 10 }]), standings: allClear(KA, KB),
    settings: marks('not_known', 'not_known', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', episodeAnswers: { w3: 'not_known' } },
  },
  {
    id: 'confirm-option-is-known', why: 'A and B not known in the short band; C, alone in the long band with a limit to confirm, is seen elsewhere: a known word, so nothing is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'confirm_first' } }, settings: marks('not_known', 'not_known', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', confirm: [] },
  },
  {
    id: 'too-few-option-is-known', why: 'a least of two: A and B twice each, not known, in the short band; B once in the long band, seen elsewhere, too few but known, so nothing is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), settings: marks('not_known', 'not_known', 'not_known', 'not_known', 'shown_elsewhere'), values: { ...review(), minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'not-ordered-option-is-known', why: 'as confirm-option-is-known, with C not ordered: its limit could not be checked, so its word still counts and nothing is named (C2-01, 8232384674)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, settings: marks('not_known', 'not_known', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC] },
  },
  {
    id: 'leader-beats-every-other', why: 'A leads the short band; in the long band B and C rise alike and A is flat, so no option beats every other there: no leader, and A is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }, { option: C, ...STRONG, sessions: 10 }]),
    standings: allClear(KA, KB, KC), values: review(), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'leader-largest-change-not-enough', why: 'A leads the short band; in the long band B rises most, 2.0 to C\'s 1.6, but not by a whole range, so B is no leader there, and A is named (C2-02, a leader with only the largest change)',
    episodes: episodes([
      { option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 },
      { option: C, before: [2, 3, 2, 3, 2], after: [4, 4, 4, 4, 4], sessions: 10 },
    ]),
    standings: allClear(KA, KB, KC), values: review(), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'leader-either-way', why: 'A leads the short band; in the long band B beats a falling A, but B\'s own answer is either way, so B is no leader, and A is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...HARMFUL, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), values: review(), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'leader-little-change', why: 'as leader-either-way with a smallest change of 1.2: B\'s own answer is little change, so B is no leader, and A is named (C2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...HARMFUL, sessions: 10 }, { option: B, ...FLAT, sessions: 10 }]),
    standings: allClear(KA, KB), values: { ...review(), smallestChange: 1.2 }, arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'disagree-neither-names', why: 'the crossed bands with A practice-only in the short band and B not known in the long one: neither band can name, but their leaders differ, so the bands disagree (C2-02)',
    episodes: crossed(), standings: allClear(KA, KB), settings: marks('practice_only', 'shown_elsewhere', 'shown_elsewhere', 'not_known'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'unconfirmed-beside-past-limit-not-known', why: 'unconfirmed-beside-past-limit with A and B not known: C, to confirm in the long band, is seen elsewhere, a known word, so nothing is named (R2-01)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG, sessions: 10 }, { option: option('drill-d'), ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'confirm_first' }, [optionKey(option('drill-d'))]: { limit: 'past_limit' } },
    settings: marks('not_known', 'not_known', 'shown_elsewhere', 'shown_elsewhere'), values: twoBands([5]), arms: ARMS, want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', confirm: [] },
  },
  {
    id: 'too-few-one-comparable-not-known', why: 'too-few-one-comparable with A and B not known: C, once and too few in the long band, is seen elsewhere, a known word, so nothing is named (R2-01)',
    episodes: episodes([
      { option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }, { option: B, ...FLAT },
      { option: C, ...STRONG, sessions: 10 }, { option: DRILL_D, ...FLAT, sessions: 10 },
    ]),
    standings: { ...allClear(KA, KB, KC), [KD]: { limit: 'past_limit' } }, settings: marks('not_known', 'not_known', 'not_known', 'not_known', 'shown_elsewhere', 'shown_elsewhere'),
    values: { ...twoBands([5]), minEpisodesPerOption: 2 }, arms: ARMS, want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KD] },
  },
  {
    id: 'not-known-not-ordered-known', why: 'not-known-out-option-known with C not ordered in place of past a limit: C\'s known word counts, so nothing is named (R2-01, 8232384674)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]), standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } },
    settings: marks('not_known', 'not_known', 'shown_elsewhere'), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC] },
  },
  {
    id: 'must-beat-every-other-confirm', why: 'must-beat-every-other with B to confirm: nothing is named, and the band keeps the differences between A and C, the options not to confirm (R2-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KC), [KB]: { limit: 'confirm_first' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB] },
  },
  {
    id: 'confidence-at-bound', why: 'a confidence of 0.999, the bound, is taken (R2-03)', episodes: TWO, standings: allClear(KA, KB),
    values: { ...VALUES, confidence: 0.999 }, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'bands-disagree-practice-leaders', why: 'the crossed bands with each band\'s leader seen only in practice and its rival elsewhere: neither can be named, and the bands disagree (R2-04)',
    episodes: crossed(), standings: allClear(KA, KB), settings: marks('practice_only', 'shown_elsewhere', 'shown_elsewhere', 'practice_only'), values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE' },
  },
  {
    id: 'bands-disagree-long-little-change', why: 'the crossed bands with A\'s long readings after all 1 and B\'s all 3, and a smallest change of 1.2: B\'s long answer is little change, so the long band has no leader, and A is named (R2-04)',
    episodes: episodes([
      { option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, before: [3, 2, 3, 2, 3], after: [1, 1, 1, 1, 1], sessions: 10 },
      { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3], sessions: 10 },
    ]),
    standings: allClear(KA, KB), values: { ...twoBands([5]), smallestChange: 1.2 }, arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'unreadable', why: 'an unreadable target is not known',
    episodes: buildEpisodes({ target: { kind: 'energy', better: null, chosenDay: null, askDays: [], trigger: null }, readings: [], executions: [], splitSessions: [], allDisputedSessions: [] },
      { rule2: { version: 'strict' }, afterWithinDays: null }),
    standings: {}, values: VALUES, arms: ARMS, want: { named: null, abstain: 'INPUT_UNREADABLE' },
  },
  { id: 'pull-missing', why: 'K0 has no default', episodes: TWO, standings: {}, values: VALUES, arms: { ...ARMS, order: 'pulled' }, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'pull-on-other-arm', why: 'K0 belongs to the pulled arm only', episodes: TWO, standings: {}, values: VALUES, arms: { ...ARMS, pull: 2 }, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  // Slice 2c (App Overwatch, #3191 comment 8233117649).
  {
    id: 'not-ordered-word-stops-practice-only', why: 'one band: A up and B flat, both seen only in practice, and C flat, seen elsewhere, whose limit could not be checked. C is not compared, but its word counts, so the pieces are not all the same and A is not named (C3-01)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, settings: marks('practice_only', 'practice_only', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC], comparable: { '0|0|0': [KA, KB] }, bandNamed: { '0|0|0': null } },
  },
  {
    id: 'leader-need-not-beat-not-ordered', why: 'A leads the short band; in the long band B rises, A is flat and C is flat with a limit that could not be checked. C is not compared, so B leads the long band without beating it, and the bands disagree (C3-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }, { option: C, ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, values: review(), arms: ARMS,
    want: { named: null, abstain: 'BANDS_DISAGREE', comparable: { '0|0|0': [KA, KB], '1|0|0': [KA, KB] } },
  },
  {
    id: 'leader-must-beat-ruling-c-rival', why: 'as leader-need-not-beat-not-ordered, with C compared and its long piece rising before the work, so ruling C abstains on it. By the numbers C rises as much as B, so B beats A there but not C, the long band has no leader, and A is named (C3-02)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 }, { option: C, ...RISING, sessions: 10 }]),
    standings: allClear(KA, KB, KC), values: review(), arms: ARMS,
    want: { named: KA, abstain: null, bandNamed: { '0|0|0': KA, '1|0|0': null }, episodeAnswers: { w5: 'not_known' } },
  },
  // Slice 2d: three wrong forms of C3-01 the cases above leave standing (E-01; App Overwatch, #3217 comment 8236575444).
  {
    id: 'not-ordered-not-known-word-stops-practice-only', why: 'as not-ordered-word-stops-practice-only, with C\'s setting not known: a not_ordered word counts whatever it is, so the pieces are not all the same and A is not named (E-01)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, settings: marks('practice_only', 'practice_only', 'not_known'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC], comparable: { '0|0|0': [KA, KB] }, bandNamed: { '0|0|0': null } },
  },
  {
    id: 'not-ordered-word-in-another-band', why: 'A up and B flat in the short band, both seen only in practice; C flat in the long band only, seen elsewhere, with a limit that could not be checked. A not_ordered word counts in its own band, so A is still named in the short one (E-01)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT, sessions: 10 }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, settings: marks('practice_only', 'practice_only', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC], bandNamed: { '0|0|0': KA, '1|0|0': null } },
  },
  {
    id: 'not-ordered-second-episode-word', why: 'one band: A up and B flat, seen only in practice, and C flat twice with a limit that could not be checked, the first seen only in practice and the second elsewhere. Every episode\'s word counts, so A is not named (E-01)',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }, { option: C, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' } }, settings: marks('practice_only', 'practice_only', 'practice_only', 'shown_elsewhere'), values: review(), arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', leftOutForLimit: [KC], comparable: { '0|0|0': [KA, KB] }, bandNamed: { '0|0|0': null } },
  },
  { id: 'confidence-just-above-bound', why: 'the next number above 0.999 is refused, so with confidence-at-bound the bound is held exactly (C2 review, a bound of 0.9990999)', episodes: TWO, standings: {}, values: { ...VALUES, confidence: 0.9990000000000001 }, arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'confidence-above-bound', why: 'a confidence above 0.999 is refused: the t multiple cannot carry it (R3191-02)', episodes: TWO, standings: {}, values: { ...VALUES, confidence: 0.9991 }, arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'allowance-below-one', why: 'the allowance is at least one', episodes: TWO, standings: {}, values: { ...VALUES, allowance: 0.5 }, arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  // ── slice 3a, the Python copy (#3240): option keys, the order of a sort, and each value and arm refused ──
  {
    id: 'key-lone-surrogate', why: 'a lineage that starts with a low half of a surrogate pair, with a high half inside and another at the end, none in a pair: JSON.stringify writes each as \\udc00 or \\ud83d, six characters, in the key',
    episodes: episodes([{ option: LONE, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(optionKey(LONE), KB), values: VALUES, arms: ARMS,
    want: { named: '["drill","\\udc00dr\\ud83dill-\\ud83d",1,"A"]', abstain: null },
  },
  {
    id: 'key-accented', why: 'a lineage with \u00e9: JSON.stringify keeps it as it is, not escaped',
    episodes: episodes([{ option: ACCENTED, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(optionKey(ACCENTED), KB), values: VALUES, arms: ARMS,
    want: { named: '["drill","drill-\u00e9",1,"A"]', abstain: null },
  },
  {
    id: 'key-large-versions', why: 'versions of 2^60 and 1e21 are written as JavaScript prints them, the second with a demand level of null',
    episodes: episodes([{ option: BIG, ...STRONG }, { option: HUGE, ...FLAT }]), standings: allClear(optionKey(BIG), optionKey(HUGE)), values: VALUES, arms: ARMS,
    want: {
      named: '["drill","drill-a",1152921504606847000,"A"]', abstain: null,
      comparable: { '0|0|0': ['["drill","drill-a",1152921504606847000,"A"]', '["drill","drill-b",1e+21,null]'] },
    },
  },
  {
    id: 'keys-sorted-by-utf16', why: 'lineages from U+1F94A and from U+E000, all flat. JavaScript sorts by UTF-16 units, so U+1F94A comes first in the band, among those unreadable and among those to confirm. Each X has no standing; each Y is to confirm',
    episodes: episodes([{ option: PX, ...FLAT }, { option: AX, ...FLAT }, { option: PY, ...FLAT }, { option: AY, ...FLAT }]),
    standings: { [optionKey(PY)]: { limit: 'confirm_first' }, [optionKey(AY)]: { limit: 'confirm_first' } }, values: VALUES, arms: ARMS,
    want: {
      named: null, abstain: 'INPUT_UNREADABLE', unreadable: [optionKey(AX), optionKey(PX)], confirm: [optionKey(AY), optionKey(PY)],
      comparable: { '0|0|0': [optionKey(AY), optionKey(PY)] },
    },
  },
  {
    id: 'confidence-as-text', why: 'a confidence of " 0.9 " is read as JavaScript reads it, as 0.9: named-clear again',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, confidence: odd(' 0.9 ') }, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'confidence-as-list', why: 'a confidence of [0.9] is read through its text, "0.9", as JavaScript reads it: named-clear again',
    episodes: TWO, standings: allClear(KA, KB), values: { ...VALUES, confidence: odd([0.9]) }, arms: ARMS, want: { named: KA, abstain: null },
  },
  {
    id: 'edge-minus-zero', why: 'a session edge of -0 is finite, so it is taken; every piece of work has at least one session, so all are above it',
    episodes: TWO, standings: allClear(KA, KB), values: twoBands([-0]), arms: ARMS, want: { named: KA, abstain: null, bandOrder: ['1|0|0'] },
  },
  {
    id: 'kind-next-line', why: 'a kind of U+0085 alone is not blank to JavaScript\'s trim, so it is taken; no option is of that kind',
    episodes: TWO, standings: allClear(KA, KB), values: VALUES, arms: ARMS, kind: '\u0085', want: { named: null, abstain: 'FEWER_THAN_TWO_OPTIONS' },
  },
  refused('confidence-nan', 'a confidence of NaN is refused', { ...VALUES, confidence: NaN }),
  refused('confidence-infinity', 'a confidence of Infinity is refused', { ...VALUES, confidence: Infinity }),
  refused('confidence-minus-zero', 'a confidence of -0 is refused: it is not above 0', { ...VALUES, confidence: -0 }),
  refused('confidence-null', 'a confidence of null is refused: JavaScript reads it as 0', { ...VALUES, confidence: odd(null) }),
  refused('allowance-nan', 'an allowance of NaN is refused', { ...VALUES, allowance: NaN }),
  refused('allowance-infinity', 'an allowance of Infinity is refused: it is not finite', { ...VALUES, allowance: Infinity }),
  refused('allowance-minus-zero', 'an allowance of -0 is refused', { ...VALUES, allowance: -0 }),
  refused('least-nan', 'a least number of episodes of NaN is refused', { ...VALUES, minEpisodesPerOption: NaN }),
  refused('least-infinity', 'a least number of Infinity is refused: it is not a whole number', { ...VALUES, minEpisodesPerOption: Infinity }),
  refused('least-minus-zero', 'a least number of -0 is refused: whole, but below 1', { ...VALUES, minEpisodesPerOption: -0 }),
  refused('least-fraction', 'a least number of 1.5 is refused', { ...VALUES, minEpisodesPerOption: 1.5 }),
  refused('edges-missing', 'band edges of null are refused', edgesOf(null)),
  refused('edges-sessions-nan', 'a session edge of NaN is refused', edgesOf({ sessions: [NaN], days: [], startingLevel: [] })),
  refused('edges-days-infinity', 'a days edge of Infinity is refused', edgesOf({ sessions: [], days: [Infinity], startingLevel: [] })),
  refused('edges-starting-level-null', 'starting-level edges of null are refused: not a list', edgesOf({ sessions: [], days: [], startingLevel: null })),
  refused('edges-minus-zero-then-zero', 'session edges -0 then 0 are refused: 0 is not above -0', twoBands([-0, 0])),
  refused('smallest-nan', 'a smallest change of NaN is refused', { ...VALUES, smallestChange: NaN }),
  refused('smallest-infinity', 'a smallest change of Infinity is refused', { ...VALUES, smallestChange: Infinity }),
  refused('smallest-minus-zero', 'a smallest change of -0 is refused: it is not positive', { ...VALUES, smallestChange: -0 }),
  refused('pull-nan', 'K0 of NaN is refused', VALUES, pulled(NaN)),
  refused('pull-infinity', 'K0 of Infinity is refused', VALUES, pulled(Infinity)),
  refused('pull-minus-zero', 'K0 of -0 is refused: it is not positive', VALUES, pulled(-0)),
  refused('order-unknown', 'an order arm the comparison does not know is refused', VALUES, { ...ARMS, order: odd('ranked') }),
  refused('range-unknown', 'a range arm the comparison does not know is refused', VALUES, { ...ARMS, range: odd('Simple') }),
  refused('kind-blank', 'a kind of a space and U+FEFF is blank to JavaScript\'s trim, and is refused', VALUES, ARMS, ' \ufeff'),
  refused('kind-not-text', 'a kind that is no text is refused', VALUES, ARMS, odd(5)),
  {
    id: 'bar-policy-missing', why: 'an episode bar with no single-case policy is refused by singleCase.ts at the setup check, before any episode is read: here no episode is usable, so ruling C never runs',
    episodes: NONE_USABLE, standings: {},
    values: { ...VALUES, episodeBar: { singleCasePolicy: odd(null), dualCriterionRule: RULE } }, arms: ARMS, want: { throws: 'SCD_POLICY_MISSING' },
  },
  {
    id: 'bar-rule-invalid', why: 'an episode bar whose rule has an alpha of NaN is refused by singleCase.ts at the setup check, with no usable episode, as above',
    episodes: NONE_USABLE, standings: {},
    values: { ...VALUES, episodeBar: { singleCasePolicy: POLICY, dualCriterionRule: { ...RULE, alpha: NaN } } }, arms: ARMS, want: { throws: 'CDC_RULE_INVALID' },
  },
  {
    id: 'wider-tie-by-rounding', why: 'the wider range. A rose 0 and fell 0.4, B rose 0.6, each from 2, 3, 2, 3, 2. A\'s scatter between its episodes, 0.04, equals its reading-error figure, but rounding puts it 4e-17 below. Within TIE the wider figure is taken, with its one degree of freedom, for A, for B and for each episode. The low is from t at one degree of freedom, tan(0.45 pi)',
    episodes: episodes([
      { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] }, { option: A, before: [2, 3, 2, 3, 2], after: [2, 2, 2, 2, 2] },
      { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3] },
    ]),
    standings: allClear(KA, KB), values: VALUES, arms: { ...ARMS, range: 'wider' },
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', lows: [[KA, KB, -2.987147682]] },
  },
  {
    id: 'wider-just-outside-tie', why: 'the wider range. A rose 2 and 1, B not at all. At this allowance A\'s reading-error figure, 0.250000000025, is above its scatter between episodes, 0.25, by 1e-10 of itself: outside TIE, so the simple figure is taken, on the spread\'s 24 degrees of freedom, and A is named',
    episodes: NEAR_TIE, standings: allClear(KA, KB), values: { ...VALUES, allowance: 4.166666667083331 }, arms: WIDER,
    want: { named: KA, abstain: null },
  },
  // On TIE's edge to the last bit (found by search): the scatter and the spread come from sums, so a sum taken in any
  // other order than the TypeScript's moves a last bit and takes the other range, with other degrees of freedom. No
  // answer lies within 0.1 of a bound, so t's own last bits cannot move one.
  {
    id: 'wider-edge-running-mean', why: 'the wider range, on TIE\'s edge: at this allowance the scatter between A\'s four episodes reaches each episode\'s reading-error figure less TIE by the last bit, so the wider figure is taken. A mean summed otherwise than as a running total from 0 moves that bit',
    episodes: lay([[A, [2, 2, 4, 4, 3], [3, 4, 4, 3, 2]], [A, [1, 3, 1, 2, 2], [3, 2, 3, 5, 5]], [A, [5, 4, 4, 2, 3], [5, 5, 3, 3, 2]], [B, [5, 1, 4, 2, 2], [4, 3, 4, 1, 3]], [A, [1, 1, 3, 1, 4], [5, 2, 1, 1, 3]]]),
    standings: allClear(KA, KB), values: { ...VALUES, allowance: 1.022494887526585 }, arms: WIDER,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'wider-edge-pooling-order', why: 'the wider range, on TIE\'s edge both ways: the scatter between episodes falls short of the reading-error figure less TIE by the last bit for each episode and for A, which keep the simple figure on the spread\'s 56 degrees of freedom, and meets it exactly for B, which takes the wider on 5. B\'s episodes come first: groups pooled in key order, or each episode\'s readings after before before, move a bit',
    episodes: lay([[B, [3, 3, 4, 2, 1], [5, 2, 5, 3, 4]], [B, [3, 2, 2, 5, 2], [1, 1, 4, 4, 3]], [B, [2, 5, 2, 4, 1], [5, 4, 3, 3, 1]],
      [A, [1, 2, 5, 5, 4], [5, 4, 5, 4, 5]], [A, [5, 3, 5, 5, 4], [3, 1, 1, 4, 4]], [A, [5, 2, 2, 1, 1], [4, 4, 5, 4, 3]], [A, [5, 3, 2, 4, 1], [3, 5, 4, 1, 1]]]),
    standings: allClear(KA, KB), values: { ...VALUES, allowance: 2.2136969696991824 }, arms: WIDER,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  refused('edges-starting-level-nan', 'a starting-level edge of NaN is refused, as a sessions\' edge of NaN is', edgesOf({ sessions: [], days: [], startingLevel: [NaN] })),
  refused('edges-starting-level-descending', 'starting-level edges of 3, then 2, are not ascending: refused', edgesOf({ sessions: [], days: [], startingLevel: [3, 2] })),
  refused('smallest-absent', 'no smallest change at all, not even null: refused', odd(Object.fromEntries(Object.entries(VALUES).filter(([key]) => key !== 'smallestChange')))),
  refused('allowance-true', 'an allowance of true, which JavaScript arithmetic would read as 1, is no number: refused', { ...VALUES, allowance: odd(true) }),
  {
    id: 'bar-zero', why: 'an episode bar of 0 is not null, so its policy is read from it, and there is none: singleCase.ts refuses it',
    episodes: TWO, standings: {}, values: { ...VALUES, episodeBar: odd(0) }, arms: ARMS, want: { throws: 'SCD_POLICY_MISSING' },
  },
  {
    id: 'unreadable-bad-allowance', why: 'an unreadable target with an allowance of 0: the values are checked first, so it is refused, not answered',
    episodes: UNREADABLE, standings: {}, values: { ...VALUES, allowance: 0 }, arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' },
  },
  {
    id: 'bad-bar-and-bad-order', why: 'no single-case policy and an unknown order: the bar is checked before the arms, so singleCase.ts refuses it',
    episodes: TWO, standings: {}, values: NO_POLICY, arms: odd({ ...ARMS, order: 'ranked' }), want: { throws: 'SCD_POLICY_MISSING' },
  },
  {
    id: 'bad-bar-and-blank-kind', why: 'no single-case policy and a blank kind: the values are checked before the kind',
    episodes: TWO, standings: {}, values: NO_POLICY, arms: ARMS, kind: ' ', want: { throws: 'SCD_POLICY_MISSING' },
  },
  {
    id: 'confirm-before-disagree', why: 'three session bands: A leads the first and B the second, and in the third C has a limit to confirm. A limit to confirm is answered before bands that disagree',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: A, ...FLAT, sessions: 10 }, { option: B, ...STRONG, sessions: 10 },
      { option: C, ...FLAT, sessions: 20, days: 20 }, { option: DRILL_D, ...FLAT, sessions: 20, days: 20 }]),
    standings: { ...allClear(KA, KB, KD), [KC]: { limit: 'confirm_first' } }, values: twoBands([5, 15]), arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KC] },
  },
  {
    id: 'pulled-spread-zero', why: 'the pulled arm when every five readings are the same: no spread, so no order to pull, and nothing is said',
    episodes: LEVEL, standings: allClear(KA, KB), values: VALUES, arms: pulled(1),
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' } },
  },
  {
    id: 'ruling-c-and-spread-zero', why: 'the same readings with a policy that needs six before: ruling C abstains and there is no spread, the two reasons given in that order',
    episodes: LEVEL, standings: allClear(KA, KB), values: { ...VALUES, episodeBar: { singleCasePolicy: { ...POLICY, minimumBaselineObservations: 6 }, dualCriterionRule: RULE } }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'not_known' } },
  },
  {
    id: 'too-few-two-listed', why: 'at least two episodes each: A and B have one and C two, so both short options are listed, in key order',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }, { option: C, ...FLAT }]),
    standings: allClear(KA, KB, KC), values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'TOO_FEW_EPISODES' },
  },
  {
    id: 'left-out-two-listed', why: 'C was not ordered and D is past its limit: both are left out, in key order, and A is named over B',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...FLAT }, { option: DRILL_D, ...FLAT }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'not_ordered' }, [KD]: { limit: 'past_limit' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC, KD] },
  },
  {
    id: 'settings-as-list', why: 'setting standings given as a list of two, for execution ids 0, 01 and 2: Object.hasOwn finds index 0 of the list, but 01 is no index as JavaScript writes one and 2 is past its end, so only A\'s setting is read',
    episodes: episodes([{ option: A, ...STRONG, id: '0' }, { option: B, ...FLAT, id: '01' }, { option: C, ...FLAT, id: '2' }]),
    standings: allClear(KA, KB, KC), settings: odd([{ standing: 'shown_elsewhere' }, { standing: 'shown_elsewhere' }]), values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'INPUT_UNREADABLE', unreadable: [KB, KC] },
  },
  {
    id: 'pulled-to-minus-zero', why: 'K0 of 1e308 pulls A\'s change of -2e-18 (one reading of 1e-17 before, then zeros) below the smallest number there is: its order value is -0, and so is A less B. The sign check meets a -0 in an answer',
    episodes: episodes([{ option: A, before: [1e-17, 0, 0, 0, 0], after: [0, 0, 0, 0, 0] }, { option: B, before: [0, 0, 0, 0, 0], after: [0, 0, 0, 0, 0] }], { kind: 'behaviour' }),
    standings: allClear(KA, KB), values: VALUES, arms: pulled(1e308),
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'either_way', [KB]: 'either_way' } },
  },
  {
    id: 'standings-null', why: 'standings of null: reading a standing throws, as Object.hasOwn does for null', episodes: TWO, standings: odd(null), values: VALUES,
    arms: ARMS, want: { throws: 'Cannot convert undefined or null to object' },
  },
  { id: 'edges-not-ascending', why: 'band edges ascend', episodes: TWO, standings: {}, values: twoBands([5, 5]), arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
];

/** Two-sided t multiples from the published table, to the digits it gives; at 0.999 and one degree of freedom it is
 * cot(0.0005 pi). */
const T_TABLE: readonly (readonly [number, number, number])[] = [
  [1, 0.95, 12.706205], [1, 0.999, 636.619249], [4, 0.95, 2.776445], [8, 0.9, 1.859548], [16, 0.9, 1.745884], [30, 0.99, 2.749996], [120, 0.95, 1.979930],
];

/** The case's setting standings, or every piece of work shown elsewhere. */
const settingsOf = (c: GoldenCase): Readonly<Record<string, WorkSetting>> => c.settings
  ?? Object.fromEntries(c.episodes.episodes.map((e) => [e.executionId, { standing: 'shown_elsewhere' as const }]));

function run(c: GoldenCase): unknown {
  try {
    return compareOptions(c.episodes, c.standings, settingsOf(c), c.values, c.arms, c.kind ?? 'drill');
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
    note: 'Golden vectors for compareOptions (apps/web/src/server/pilot/improvementComparison.ts), SHADOW item 21 slice 2b. Written by improvementComparisonGolden.test.ts; never edit by hand. Each input is what buildEpisodes returns for made-up records. Values and arms are fixtures chosen to land on a branch; none is approved. Options are keyed by optionKey, the JavaScript JSON.stringify of [kind, lineage, version, demand level] with no spaces; setting standings by execution id; the setting of an option in a band is the one its episodes there reduce to. A case that throws gives the error code before its colon. Numbers are as JavaScript computes them and must match within the stated tolerance; t_multiples come from the beta quantile. Each band lists the difference of every ordered pair of compared options with a spread, except those to or from an option with a limit to confirm, which has none: the figures the naming test reads.',
    answers: ANSWERS,
    not_known_reasons: NOT_KNOWN_REASONS,
    abstain_reasons: ABSTAIN_REASONS,
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    t_multiples: T_TABLE.map(([df, confidence]) => ({ df, confidence, t: tMultiple(df, confidence) })),
  }).slice(0, -1);
  const lines = CASES.map((c) => ascii(JSON.stringify({ id: c.id, why: c.why, input: { episodes: c.episodes, standings: c.standings, settings: settingsOf(c), values: c.values, arms: c.arms, kind: c.kind ?? 'drill' }, expected: run(c) }, marker)));
  return `${head},\n"cases": [\n${lines.join(',\n')}\n]}\n`;
}

/** Every character outside ASCII is written escaped, so a file holds no invisible character; it parses to the same text. */
const ascii = (line: string): string => line.replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** tMultiple's own refusals, which compareOptions never reaches: its setup check refuses such values first. */
const T_REFUSED: readonly (readonly [number, number])[] = [[0, 0.9], [-0, 0.9], [NaN, 0.9], [Infinity, 0.9], [4, 0], [4, -0], [4, 1], [4, NaN], [4, Infinity]];

const thrown = (call: () => unknown): { readonly name: string; readonly message: string } => {
  try {
    call();
  } catch (error) {
    return { name: (error as Error).name, message: (error as Error).message };
  }
  throw new Error('fixture: nothing was thrown');
};

/** A second file, so the first keeps every line it had: the whole of each error, which the first gives up to its colon. */
function buildErrors(): string {
  const head = JSON.stringify({
    note: 'What compareOptions and tMultiple throw (apps/web/src/server/pilot/improvementComparison.ts), SHADOW item 21 slice 3a. Written by improvementComparisonGolden.test.ts; never edit by hand. For each case of improvement_comparison.json that throws, in its order, the error\'s name and whole message; then tMultiple\'s own refusals, which compareOptions never reaches, since its setup check refuses such values first. A RangeError is a ValueError in the Python copy.',
  }).slice(0, -1);
  const cases = CASES.filter((c) => 'throws' in c.want)
    .map((c) => ascii(JSON.stringify({ id: c.id, ...thrown(() => compareOptions(c.episodes, c.standings, settingsOf(c), c.values, c.arms, c.kind ?? 'drill')) })));
  const t = T_REFUSED.map(([df, confidence]) => ascii(JSON.stringify({ df, confidence, ...thrown(() => tMultiple(df, confidence)) }, marker)));
  return `${head},\n"cases": [\n${cases.join(',\n')}\n],\n"t_multiple": [\n${t.join(',\n')}\n]}\n`;
}

describe('comparison golden vectors', () => {
  const text = buildGolden();

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('the committed errors file matches what the TypeScript throws', () => {
    const errors = buildErrors();
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(ERRORS_FILE, errors);
      return;
    }
    expect(fs.existsSync(ERRORS_FILE) ? fs.readFileSync(ERRORS_FILE, 'utf8').replace(/\r\n/g, '\n') : '').toBe(errors);
  });

  // To the table's last digit, or within 1e-7 of it where that is wider: the precision MAX_CONFIDENCE rests on, which
  // only the row at the bound, t near 637, needs.
  it('the t multiples match the published table', () => {
    for (const [df, confidence, t] of T_TABLE) expect(Math.abs(tMultiple(df, confidence) - t)).toBeLessThan(Math.max(5e-6, 1e-7 * t));
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s gives what was written down for it', (_id, c) => {
    const got = run(c) as ReturnType<typeof compareOptions> | { throws: string };
    if ('throws' in c.want) {
      expect(got).toEqual({ throws: c.want.throws });
      return;
    }
    if ('throws' in got) throw new Error(`threw ${got.throws}`);
    const want = c.want;
    expect([got.named, got.abstain]).toEqual([want.named, want.abstain]);
    if (want.answers) {
      const one = got.bands.length === 1 ? got.bands[0] : undefined;
      expect(Object.fromEntries(one!.options.map((o) => [o.option, o.answer]))).toEqual(want.answers);
    }
    if (want.improvedAfter) expect(Object.fromEntries(got.episodes.map((e) => [e.executionId, e.improvedAfter]))).toEqual(want.improvedAfter);
    if (want.leftOutForLimit) expect(got.bands.flatMap((b) => b.leftOutForLimit)).toEqual(want.leftOutForLimit);
    if (want.confirm) expect(got.confirm).toEqual(want.confirm);
    if (want.bandOrder) expect(got.bands.map((b) => b.band)).toEqual(want.bandOrder);
    for (const [id, band] of Object.entries(want.episodeBands ?? {})) expect(got.episodes.find((e) => e.executionId === id)?.band).toBe(band);
    if (want.unreadable) expect(got.unreadable).toEqual(want.unreadable);
    for (const [band, name] of Object.entries(want.bandNamed ?? {})) expect(got.bands.find((b) => b.band === band)?.named).toBe(name);
    for (const [band, keys] of Object.entries(want.comparable ?? {})) expect(got.bands.find((b) => b.band === band)?.comparable).toEqual(keys);
    if (want.comparedWith) expect(got.bands.find((b) => b.named !== null)?.comparedWith).toEqual(want.comparedWith);
    for (const [band, keys] of Object.entries(want.bandComparedWith ?? {})) expect(got.bands.find((b) => b.band === band)?.comparedWith).toEqual(keys);
    for (const [id, answer] of Object.entries(want.episodeAnswers ?? {})) expect(got.episodes.find((e) => e.executionId === id)?.answer).toBe(answer);
    for (const [band, marks] of Object.entries(want.bandSettings ?? {})) {
      expect(Object.fromEntries(got.bands.find((b) => b.band === band)!.options.map((o) => [o.option, o.setting]))).toEqual(marks);
    }
    for (const [x, y, low] of want.lows ?? []) {
      const found = got.bands.flatMap((b) => b.differences).find((d) => d.option === x && d.against === y);
      expect(found?.low).toBeCloseTo(low, 9);
    }
  });

  it('each case read back from the committed file gets the answer the file holds, as the Python copy reads it', () => {
    // The file, not the objects in memory: these can hold what JSON cannot (undefined, a shared reference).
    type Input = Pick<GoldenCase, 'episodes' | 'standings' | 'values' | 'arms'> & { readonly settings: Readonly<Record<string, WorkSetting>>; readonly kind: string };
    const file = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'), revive) as { cases: { readonly id: string; readonly input: Input; readonly expected: unknown }[] };
    expect(file.cases.map((c) => c.id)).toEqual(CASES.map((c) => c.id));
    for (const { id, input, expected } of file.cases) {
      let got: unknown;
      try {
        got = compareOptions(input.episodes, input.standings, input.settings, input.values, input.arms, input.kind);
      } catch (error) {
        got = { throws: (error as Error).message.split(':')[0] };
      }
      expect([id, JSON.stringify(got, marker)]).toEqual([id, JSON.stringify(expected, marker)]);
    }
  });

  it('case ids are unique, and the cases reach every answer and every reason no option is named', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    const results = CASES.map(run).filter((r): r is ReturnType<typeof compareOptions> => !('throws' in (r as object)));
    const answers = results.flatMap((r) => [...r.bands.flatMap((b) => b.options.map((o) => o.answer)), ...r.episodes.map((e) => e.answer)]);
    expect([...new Set(answers)].sort()).toEqual([...ANSWERS].sort());
    const reasons = results.flatMap((r) => [...r.bands.flatMap((b) => b.options.flatMap((o) => o.reasons)), ...r.episodes.flatMap((e) => e.reasons)]);
    expect([...new Set(reasons)].sort()).toEqual([...NOT_KNOWN_REASONS].sort());
    expect([...new Set(results.map((r) => r.abstain).filter((a) => a !== null))].sort()).toEqual([...ABSTAIN_REASONS].sort());
  });
});
