// SHADOW item 21, slice 2b: the comparison (docs/current/SHADOW_IMPROVE_DESIGN.md sections 3.2, 3.3, 4.3 and 4.5).
//
// Pure, and nothing in the app calls it. It takes one athlete's episodes on one target (improvementEpisodes.ts), each
// option's limit (slice 1), each piece of work's setting standing (slice 6), the values and the arms, and gives each
// option's answer, each episode's answer and "Improved after", and the one option that may be named, or why none is.
// Closed-form arithmetic on this athlete's own readings only: no language model, no other athlete, nothing stored.
// Nothing here is shown until the simulation passes (section 8); research/sim/golden/improvement_comparison.json holds
// it for the slice 3 Python copy.
//
// The spread is pooled over every usable episode's five-and-five, four degrees of freedom a group. An option's average
// over m episodes in a band has reading-error variance spread² x allowance x (1/5 + 1/5) / m. A range is the value plus
// or minus a Student t multiple of its standard error, with the t from the beta quantile (no new numerics).
//
// THE ARMS (every one the simulation compares; App Overwatch, #3005 comment 8188849183, answer A):
//   range 'simple'   -- the variance above.
//   range 'wider'    -- the scatter of episode changes round their own option's average (under (d), round its per-
//                       session fit; below), pooled over every (option, band) with two or more episodes, divided by
//                       m, is set against the simple figure; the larger is
//                       used, with its degrees of freedom. With no option repeated it is the simple range (section 4.3).
//   order 'difference' (c) -- options are compared by the difference of their average changes (section 4.3).
//   order 'per_session' (d) -- the same test on each episode's change divided by its delivered sessions; the reading-
//                       error variance of the average becomes spread² x allowance x (1/5 + 1/5) x sum(1/n_i²) / m². The
//                       wider range's figure is the scatter of the changes round each option's per-session fit through
//                       zero in the band, n_i x sum(n_i x change_i) / sum(n_i²), pooled as (c)'s is, with m - 1 degrees
//                       of freedom for each, times the same sum(1/n_i²) / m² (App Overwatch, #3242 comment 8275103378).
//                       Where an option's pieces in a band have the same sessions the fit is its average change, as
//                       under (c); with mixed sessions, centring on the average would count the sessions' own
//                       differences as scatter. It assumes, as (c) does, that an episode's own variation adds the same
//                       variance to its change whatever its sessions; a change divided by n then has that variance
//                       divided by n², as the readings' is, so the scatter is put on the simple range's own model. If
//                       the per-session rate varies between episodes instead, one scatter pooled over every band is too
//                       wide for short work and too narrow for long work, under (c) as well; slice 3b's generators are
//                       to measure it. It is set against the simple figure as under (c), both scaled alike, so every
//                       option takes the scatter, or every option the simple figure, but for rounding at TIE's edge.
//                       Where in every band each option's pieces share their sessions, (d) takes the scatter where (c)
//                       does, again but for rounding at TIE's edge; with one session to every piece its figures are
//                       (c)'s to the bit. The scatter of the per-session values themselves, pooled over
//                       every band, was narrowed by long work, whose values are small, and gave false differences in
//                       short bands (LOW 3 of #3191 comment 8228029625; App Overwatch, #3005 comment 8260149734).
//                       Section 4.3 defines the wider range by the scatter of episode changes; this is that scatter,
//                       round (d)'s own fit, as 4.3 says for this order. 4.3 divides both figures by m, (c)'s scaling;
//                       (d) scales both by sum(1/n_i²) / m² instead, which goes back to two reviewers with 4.3 if (d)
//                       wins (section 8). The sessions band stays.
//   order 'pulled' (e) -- each option's average change in the band is pulled toward zero as if K0 episodes of zero change
//                       were added, m x average / (m + K0), and its error is scaled by the same m / (m + K0). One K0, an
//                       input with no default, taken from a list fixed in slice 3b's pre-registration. The form is section
//                       4.6's K (call 18) with zero in place of the gym total. Under the wider range its figure is
//                       (c)'s shown one, the scatter of the changes over m or the simple figure where that is larger,
//                       scaled by the same (m / (m + K0))²; the per-session scatter was never in it.
// Each order arm changes the difference test only. Bands, answer 4 for a named option, the whole range of every
// difference above zero, the limits, the practice-only guard and the least number of episodes are (c)'s under every arm,
// and the answer shown for an option (3.2) is the same under every order arm.
//
// Readings of the design kept here:
//   * when two or more of a band's options could be compared (section 6, "at least two options in a band could be
//     compared": not out for a limit, and not a missing input) and one has an unconfirmed limit, no option is named
//     anywhere (4.5: "No option is named");
//   * a band where any option that could be compared has fewer episodes than the least (4.3, "of each option in the band"),
//     and at least two could be compared, names nothing, and then no option is named anywhere, as with a limit, so the
//     option tried more often cannot win by habit (section 8: "Familiar options must not win by habit"); when nothing is
//     named for that reason the coach sees 4.5's "Not enough evidence to order these";
//   * an option whose answer is not known still counts as one the named option must beat;
//   * an option slice 1 marks "not_ordered" is out of the comparison like one past a limit. Slice 1 gives it for a limit
//     or level it could not check: an adult's limit it could not read (section 6: "For an adult the option it touches is
//     not ordered"), a free-text step, a contact level or hard or open days it could not find, and a minor's
//     sparring-level option with no 7-day number ("sparring-level options are not ordered"). It does not block its
//     band: section 6 asks the confirmation only of "each option that could be compared";
//   * the limit names are slice 1's OptionLimitStatus (#3188) as it is: clear, past_limit (a coach's "does not fit"
//     included), not_ordered and confirm_first;
//   * an option whose limit is missing or cannot be read here, or with a usable episode of the kind ordered whose piece
//     of work has a setting standing missing or not read here, is a missing input: nothing is named (INPUT_UNREADABLE;
//     4.3, "Abstains ... when any input is missing"), and the coach is not asked to confirm it. It is listed as out
//     for a limit only when its limit can be read and is past_limit or not_ordered (section 6, an option past a limit
//     is "listed under its own heading"; section 8, row 9, "an option left out because of a limit is always
//     mentioned");
//   * when nothing is named, no band names an option either;
//   * readings all the same add exactly no scatter, so a spread of zero is found as zero (4.3, "Abstains: when the
//     spread is zero"), whatever the rounding of their average;
//   * the wider range's scatter is pooled over every (option, band), since an option's average is taken within a band;
//     one episode's own answer under the wider range uses that scatter with m = 1;
//   * drills, workouts and nutrition are never ordered against each other (section 5, step 3: "Order, or abstain,
//     inside one target and one kind"). A call orders the one kind it is given: only that kind's options and episodes
//     are rated and listed, and the spread and the wider range's scatter stay pooled over every usable episode on the
//     target (4.3, "all the athlete's usable episodes");
//   * at a tie between the wider range's scatter and the simple figure, the scatter is used, with its fewer degrees of
//     freedom, so the range is the wider of the two: the scatter is set aside only when smaller by more than TIE of the
//     simple figure, so the order a sum ran in cannot decide which;
//   * the setting standing comes per piece of work, keyed by execution id, as slice 6's settingStanding makes it
//     (#3187), and is reduced per option in each band (App Overwatch, #3005 comment 8224226694, answer A):
//     shown_elsewhere only when every one of the option's usable episodes in that band is, practice_only only when
//     every one is, and not_known for anything else, a mix included. Limits stay per option. Slice 6 gives not_known
//     for work whose setting is context:session, on either side (8224442011); nothing here changes for it;
//   * section 5's guard ("An option marked 'in practice only', or whose settings are not known, cannot be named,
//     unless every compared option is the same") lets an option be named only when its mark in the band is
//     shown_elsewhere, or when every usable episode of every compared option in the band, and of every option in it
//     whose limit could not be checked (not_ordered), has one and the same standing, so a mix is never the same (App
//     Overwatch, #3191 comment 8228030633, in place of 8224226694 there; not_ordered, #3191 comment 8233117649).
//     That one standing may be not_known only when no usable episode of any option in any band has a known standing
//     (#3005 comment 8229971673): where settings were recorded, one that was not is missing, not a match. Only an
//     option past a limit is left out of that, a known fact; a not_ordered option's word counts, since its limit could
//     not be checked (#3191 comment 8232384674);
//   * bands disagree (4.3, two bands that "would name different options") when their leaders differ. A band's leader
//     is the option it would name from its numbers alone, before the practice-only guard and before ruling C's
//     abstention; a short band, or one with fewer than two options to compare, has none (8228030633);
//   * two properties are told apart (8232384674). A setting not known makes no name that the same piece with a known
//     setting would not, unless that was the last known word. A new piece may make a name through its readings, which
//     are evidence, whatever its setting. Slice 3b measures the two ways the last known word can still be lost: it
//     becomes not_known in place (8229971673), or the episode that holds it becomes unusable and is used for nothing
//     (4.1);
//   * an option still to confirm has no difference to or from it (section 6, "An option is not compared or named until
//     its uncheckable limits are confirmed"), and stays comparable, so the coach is asked about it (8228030633);
//   * confidence above 0.999 is refused: a numerical bound, not a policy (MAX_CONFIDENCE);
//   * energy gets no setting standing (8191315834), so the caller passes not_known for each piece of work and the
//     practice-only guard does nothing; a setting standing with no standing that can be read cannot be read.

import type { Episode, EpisodesResult, RecordedOption } from './improvementEpisodes';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import { betaQuantile } from './patterns/inference/beta';
import {
  assertDualCriterionRule,
  assertSingleCaseDesignPolicy,
  assessRulingC,
  type DualCriterionRule,
  type SingleCaseDesignPolicy,
  type SingleCaseVerdict,
} from './patterns/inference/singleCase';

/** Section 3.2's answers, in its order. 'after_better' is answer 4, "readings after were higher" turned to the better side. */
export const ANSWERS = ['not_known', 'little_change', 'after_worse', 'after_better', 'either_way'] as const;
export type Answer = (typeof ANSWERS)[number];

/** Why an answer is "not known". */
export const NOT_KNOWN_REASONS = ['NO_EPISODE_BAR', 'RULING_C_ABSTAINED', 'SPREAD_ZERO'] as const;
export type NotKnownReason = (typeof NOT_KNOWN_REASONS)[number];

/** Section 4.5: why no option is named, first that fits. */
export const ABSTAIN_REASONS = [
  'INPUT_UNREADABLE', 'FEWER_THAN_TWO_OPTIONS', 'DIFFERENT_CONDITIONS', 'CONFIRM_LIMITS', 'BANDS_DISAGREE', 'TOO_FEW_EPISODES',
  'NO_CLEAR_DIFFERENCE',
] as const;
export type AbstainReason = (typeof ABSTAIN_REASONS)[number];

/** Slice 1's OptionLimitStatus (#3188), as it is: a coach's "does not fit" is stored there as past_limit. */
const LIMITS = ['clear', 'past_limit', 'not_ordered', 'confirm_first'] as const;
/** Out of the comparison, and named on the screen as left out because of a limit. */
const OUT: readonly OptionStanding['limit'][] = ['past_limit', 'not_ordered'];
const SETTINGS = ['shown_elsewhere', 'practice_only', 'not_known'] as const;
export type Setting = (typeof SETTINGS)[number];

export interface OptionStanding {
  /** From the limits (slice 1): past a limit and not ordered are out of the comparison and mentioned; confirm_first blocks. */
  readonly limit: (typeof LIMITS)[number];
}

/** One piece of work's setting standing, keyed by its execution id, as slice 6's settingStanding makes it (#3187). Only
 * `standing` is read here. */
export interface WorkSetting {
  readonly standing: Setting;
}

/** The values the simulation chooses. None is approved here. */
export interface ComparisonValues {
  readonly confidence: number;
  readonly allowance: number;
  readonly minEpisodesPerOption: number;
  /** Ascending edges; a value on an edge is in the band above it. */
  readonly bandEdges: { readonly sessions: readonly number[]; readonly days: readonly number[]; readonly startingLevel: readonly number[] };
  /** The smallest change that matters; null until a source supplies it, and then answer 2 is never given. */
  readonly smallestChange: number | null;
  /** Ruling C's approved values for episodes; null while none exists, and then every answer is "not known". */
  readonly episodeBar: { readonly singleCasePolicy: SingleCaseDesignPolicy; readonly dualCriterionRule: DualCriterionRule } | null;
}

export interface ComparisonArms {
  readonly order: 'difference' | 'per_session' | 'pulled';
  /** K0: a positive number for 'pulled', and null for the others. No default. */
  readonly pull: number | null;
  readonly range: 'simple' | 'wider';
}

export interface Estimate {
  readonly value: number;
  readonly variance: number;
  readonly df: number;
}

export interface Answered {
  readonly answer: Answer;
  readonly reasons: readonly NotKnownReason[];
  /** The range; null when the answer is not known. */
  readonly low: number | null;
  readonly high: number | null;
}

export interface BandOption extends Answered {
  readonly option: string;
  readonly episodes: number;
  /** Its setting standing in this band, reduced from its episodes' pieces of work; null when one cannot be read. */
  readonly setting: Setting | null;
  /** Average change in the better direction. */
  readonly change: number;
  /** What the difference test uses under the order arm; null when there is no spread. */
  readonly order: Estimate | null;
}

/** One option's order value less another's in a band, with the range the naming test reads. */
export interface Difference {
  readonly option: string;
  readonly against: string;
  readonly value: number;
  readonly low: number;
  readonly high: number;
  readonly df: number;
}

export interface Band {
  readonly band: string;
  readonly options: readonly BandOption[];
  /** Every option not out for a limit, with its limit and every setting standing behind its usable episodes read. */
  readonly comparable: readonly string[];
  /**
   * Each ordered pair of comparable options with a spread, none to or from an option still to confirm (section 6: "An
   * option is not compared or named until its uncheckable limits are confirmed"). An option is named only if every one
   * of its lows is above 0.
   */
  readonly differences: readonly Difference[];
  readonly tooFewEpisodes: readonly string[];
  /** Options out of the comparison: past a limit, or not ordered because slice 1 could not check one. */
  readonly leftOutForLimit: readonly string[];
  readonly unconfirmed: readonly string[];
  /** The option this band names, or null; null in every band when the comparison names nothing. */
  readonly named: string | null;
  readonly comparedWith: readonly string[];
}

export interface EpisodeAnswer extends Answered {
  readonly executionId: string;
  readonly option: string;
  readonly band: string;
  readonly rulingC: SingleCaseVerdict | null;
  /** Section 3.3: answer 4 on this one episode and both of ruling C's tests met. Never that the work was the cause. */
  readonly improvedAfter: boolean;
}

export interface Comparison {
  readonly state: 'read' | 'unreadable';
  readonly named: string | null;
  readonly abstain: AbstainReason | null;
  /** Options to confirm before anything can be named. */
  readonly confirm: readonly string[];
  /** Options whose limit, or a setting standing behind one of their usable episodes, cannot be read: nothing is named. */
  readonly unreadable: readonly string[];
  readonly spread: { readonly variance: number; readonly df: number } | null;
  readonly bands: readonly Band[];
  readonly episodes: readonly EpisodeAnswer[];
}

const PHASE_TERM = (1 / APPROVED_ATHLETE_LESSON_V1.baselinePoints) + (1 / APPROVED_ATHLETE_LESSON_V1.afterPoints);
/** The share of the simple figure within which the wider range's scatter counts as a tie (the golden file's tolerance). */
const TIE = 1e-12;
const ABSTAINS: readonly SingleCaseVerdict[] = ['insufficient_evidence', 'baseline_unstable'];

/** The key an option is compared by: kind, lineage, version and demand level. */
export const optionKey = (option: RecordedOption): string => JSON.stringify([option.kind, option.lineage, option.version, option.demandLevel]);

function mean(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/**
 * The pooled variance round each group's own mean, and its degrees of freedom (groups of one add nothing). Given each
 * value's sessions, round the group's per-session fit through zero instead, n x sum(n x value) / sum(n²), the least
 * squares line through zero; where a group's sessions are all the same that fit is its mean, and the mean's own
 * arithmetic is kept.
 */
function pooled(groups: readonly (readonly number[])[], sessions?: readonly (readonly number[])[]): { variance: number; df: number } | null {
  let squares = 0;
  let df = 0;
  for (const [g, group] of groups.entries()) {
    if (group.length < 2) continue;
    const n = sessions?.[g];
    if (n !== undefined && !n.every((count) => count === n[0])) {
      let cross = 0;
      let square = 0;
      for (const [i, value] of group.entries()) {
        cross += n[i] * value;
        square += n[i] * n[i];
      }
      const rate = cross / square;
      for (const [i, value] of group.entries()) {
        const d = value - n[i] * rate;
        squares += d * d;
      }
    } else if (!group.every((value) => value === group[0])) {
      // Readings all the same add nothing: the average of five 1/9s is not exactly 1/9.
      const centre = mean(group);
      for (const value of group) {
        const d = value - centre;
        squares += d * d;
      }
    }
    df += group.length - 1;
  }
  return df > 0 ? { variance: squares / df, df } : null;
}

/** The two-sided Student t multiple: P(|T| > t) = I_{df/(df+t²)}(df/2, 1/2) = 1 - confidence. */
export function tMultiple(df: number, confidence: number): number {
  if (!(df > 0) || !(confidence > 0 && confidence < 1)) throw new RangeError('tMultiple needs df > 0 and confidence in (0, 1).');
  const x = betaQuantile(df / 2, 0.5, 1 - confidence);
  return Math.sqrt((df * (1 - x)) / x);
}

const ascending = (edges: unknown): boolean => Array.isArray(edges)
  && edges.every((edge, i) => Number.isFinite(edge) && (i === 0 || edge > edges[i - 1]));

/**
 * The highest confidence taken: a numerical bound, not a policy (App Overwatch, #3191 comment 8228030633). From 0.5 up
 * to it the t multiple is within 1e-7 of the exact figure (measured in steps of 0.0001 at 17 degrees of freedom from 1
 * to 200). Above it, betaQuantile's stop at an absolute 1e-12 leaves t too small, by up to 3.6e-6 of it at one degree
 * of freedom below 0.9999, so the range is too narrow.
 */
const MAX_CONFIDENCE = 0.999;

/** A bad value or arm is a caller's bug, not an abstention. */
export function assertComparisonSetup(values: ComparisonValues, arms: ComparisonArms): void {
  const fail = (what: string): never => { throw new TypeError(`COMPARISON_SETUP_INVALID: ${what}`); };
  if (!(values.confidence > 0 && values.confidence <= MAX_CONFIDENCE)) fail(`confidence must be above 0 and at most ${MAX_CONFIDENCE}.`);
  if (!(Number.isFinite(values.allowance) && values.allowance >= 1)) fail('allowance must be at least 1.');
  if (!(Number.isInteger(values.minEpisodesPerOption) && values.minEpisodesPerOption >= 1)) fail('minEpisodesPerOption must be a whole number, at least 1.');
  const edges = values.bandEdges;
  if (!edges || !ascending(edges.sessions) || !ascending(edges.days) || !ascending(edges.startingLevel)) fail('band edges must be ascending finite numbers.');
  if (values.smallestChange !== null && !(Number.isFinite(values.smallestChange) && values.smallestChange > 0)) fail('smallestChange is null or positive.');
  if (values.episodeBar !== null) {
    assertSingleCaseDesignPolicy(values.episodeBar.singleCasePolicy);
    assertDualCriterionRule(values.episodeBar.dualCriterionRule);
  }
  if (!['difference', 'per_session', 'pulled'].includes(arms.order)) fail('order must be difference, per_session or pulled.');
  if (arms.order === 'pulled' ? !(Number.isFinite(arms.pull) && (arms.pull as number) > 0) : arms.pull !== null) {
    fail('pull (K0) is a positive number for pulled, and null otherwise.');
  }
  if (arms.range !== 'simple' && arms.range !== 'wider') fail('range must be simple or wider.');
}

const bandIndex = (edges: readonly number[], value: number): number => edges.filter((edge) => edge <= value).length;

function answerOf(estimate: Estimate | null, reasons: NotKnownReason[], values: ComparisonValues): Answered {
  if (reasons.length > 0 || estimate === null) return { answer: 'not_known', reasons, low: null, high: null };
  const half = tMultiple(estimate.df, values.confidence) * Math.sqrt(estimate.variance);
  const low = estimate.value - half;
  const high = estimate.value + half;
  const delta = values.smallestChange;
  let answer: Answer = 'either_way';
  if (delta !== null && low > -delta && high < delta) answer = 'little_change';
  else if (high < 0) answer = 'after_worse';
  else if (low > 0) answer = 'after_better';
  return { answer, reasons, low, high };
}

export function compareOptions(
  result: EpisodesResult,
  standings: Readonly<Record<string, OptionStanding>>,
  settings: Readonly<Record<string, WorkSetting>>,
  values: ComparisonValues,
  arms: ComparisonArms,
  kind: string,
): Comparison {
  assertComparisonSetup(values, arms);
  if (typeof kind !== 'string' || kind.trim().length === 0) throw new TypeError('COMPARISON_SETUP_INVALID: kind is the one kind ordered.');
  if (result.state === 'unreadable') {
    return { state: 'unreadable', named: null, abstain: 'INPUT_UNREADABLE', confirm: [], unreadable: [], spread: null, bands: [], episodes: [] };
  }
  const usable = result.episodes.filter((e): e is Episode & { option: RecordedOption; change: number; startingLevel: number } => e.usable);
  const read = <T>(from: Readonly<Record<string, unknown>>, key: string, field: string, known: readonly T[]): T | null => {
    const given = (Object.hasOwn(from, key) ? from[key] : null) as Record<string, unknown> | null;
    return known.find((k) => k === given?.[field]) ?? null;
  };
  const settingOf = (executionId: string): Setting | null => read(settings, executionId, 'standing', SETTINGS);
  const spreadFit = pooled(usable.flatMap((e) => [e.beforeValues, e.afterValues]));
  const spread = spreadFit !== null && spreadFit.variance > 0 ? spreadFit : null;
  const bar = values.episodeBar;
  const rated = usable.map((e) => {
    const edges = values.bandEdges;
    return {
      episode: e,
      key: optionKey(e.option),
      band: [bandIndex(edges.sessions, e.sessions), bandIndex(edges.days, e.daysFirstToLast!), bandIndex(edges.startingLevel, e.startingLevel)],
      perSession: e.change / e.sessions,
      rulingC: bar === null ? null : assessRulingC(
        { baseline: e.beforeValues, treatment: e.afterValues, direction: result.better! },
        bar.singleCasePolicy,
        bar.dualCriterionRule,
      ).verdict,
    };
  });
  type Rated = (typeof rated)[number];
  const bandKey = (r: Rated) => r.band.join('|');
  const groups = new Map<string, Rated[]>();
  for (const r of rated) {
    const id = `${bandKey(r)}#${r.key}`;
    groups.set(id, [...(groups.get(id) ?? []), r]);
  }
  const grouped = [...groups.values()];
  const betweenChange = pooled(grouped.map((g) => g.map((r) => r.episode.change)));
  // (d)'s: round each group's per-session fit through zero (App Overwatch, #3242 comment 8275103378).
  const betweenFit = pooled(grouped.map((g) => g.map((r) => r.episode.change)), grouped.map((g) => g.map((r) => r.episode.sessions)));

  /** The estimate of an average under the range arm: the reading-error figure, or the between-episode one if larger or tied. */
  const estimate = (value: number, readingTerm: number, between: { variance: number; df: number } | null, m: number): Estimate | null => {
    if (spread === null) return null;
    const simple = { value, variance: spread.variance * values.allowance * PHASE_TERM * readingTerm, df: spread.df };
    if (arms.range === 'wider' && between !== null && between.variance / m >= simple.variance * (1 - TIE)) {
      return { value, variance: between.variance / m, df: between.df };
    }
    return simple;
  };
  const notKnown = (members: readonly Rated[]): NotKnownReason[] => [
    ...(bar === null ? ['NO_EPISODE_BAR' as const] : []),
    ...(members.some((r) => r.rulingC !== null && ABSTAINS.includes(r.rulingC)) ? ['RULING_C_ABSTAINED' as const] : []),
    ...(spread === null ? ['SPREAD_ZERO' as const] : []),
  ];

  // Only the kind ordered is rated from here on; the spread and the scatter above are over every kind.
  const ofKind = rated.filter((r) => r.episode.option.kind === kind);
  // One that cannot be read is in no band's comparison and nothing is named; a limit it has still leaves it out.
  const limitRead = (key: string) => read(standings, key, 'limit', LIMITS);
  const unreadable = [...new Set(ofKind.map((r) => r.key))].filter((key) => limitRead(key) === null
    || ofKind.some((r) => r.key === key && settingOf(r.episode.executionId) === null)).sort();
  const limitOf = (key: string) => (unreadable.includes(key) ? null : limitRead(key));
  // "Not known" is "the same" only when no usable episode, in any band, of an option not past a limit has a known
  // standing: a not_ordered option's word counts (8232384674).
  const nothingKnown = ofKind.filter((r) => limitOf(r.key) !== null && limitRead(r.key) !== 'past_limit')
    .every((r) => settingOf(r.episode.executionId) === 'not_known');
  const episodes: EpisodeAnswer[] = ofKind.map((r) => {
    const answered = answerOf(estimate(r.episode.change, 1, betweenChange, 1), notKnown([r]), values);
    return {
      executionId: r.episode.executionId, option: r.key, band: bandKey(r), rulingC: r.rulingC, ...answered,
      improvedAfter: answered.answer === 'after_better' && r.rulingC === 'effect_supported',
    };
  });

  const bandKeys = [...new Set(ofKind.map(bandKey))].sort((a, b) => {
    const [x, y] = [a.split('|').map(Number), b.split('|').map(Number)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  const built = bandKeys.map((band): { band: Band; leader: string | null } => {
    const members = ofKind.filter((r) => bandKey(r) === band);
    const fromNumbers = new Map<string, Answer>();
    const keys = [...new Set(members.map((r) => r.key))].sort();
    const options: BandOption[] = keys.map((key) => {
      const group = members.filter((r) => r.key === key);
      const m = group.length;
      const change = mean(group.map((r) => r.episode.change));
      const shown = estimate(change, 1 / m, betweenChange, m);
      let order = shown;
      if (arms.order === 'per_session') {
        let inverseSquares = 0;
        for (const r of group) inverseSquares += 1 / (r.episode.sessions * r.episode.sessions);
        // The scatter round the fit times sum(1/n²) / m² once estimate divides by m; with one session each, (c)'s exactly.
        const scaled = betweenFit === null ? null : { variance: betweenFit.variance * (inverseSquares / m), df: betweenFit.df };
        order = estimate(mean(group.map((r) => r.perSession)), inverseSquares / (m * m), scaled, m);
      } else if (arms.order === 'pulled' && shown !== null) {
        const f = m / (m + (arms.pull as number));
        order = { value: f * change, variance: f * f * shown.variance, df: shown.df };
      }
      const marks = group.map((r) => settingOf(r.episode.executionId));
      const setting = marks.includes(null) ? null
        : marks.every((mark) => mark === 'shown_elsewhere') ? 'shown_elsewhere'
          : marks.every((mark) => mark === 'practice_only') ? 'practice_only' : 'not_known';
      fromNumbers.set(key, answerOf(shown, notKnown(group).filter((reason) => reason !== 'RULING_C_ABSTAINED'), values).answer);
      return { option: key, episodes: m, setting, change, order, ...answerOf(shown, notKnown(group), values) };
    });
    const out = keys.filter((key) => OUT.some((limit) => limit === limitRead(key)));
    const compared = options.filter((o) => !out.includes(o.option) && limitOf(o.option) !== null);
    const unconfirmed = compared.length >= 2 ? compared.filter((o) => limitOf(o.option) === 'confirm_first').map((o) => o.option) : [];
    const tooFewEpisodes = compared.filter((o) => o.episodes < values.minEpisodesPerOption).map((o) => o.option);
    const ordered = compared.filter((o) => !unconfirmed.includes(o.option));
    const differences: Difference[] = ordered.flatMap((x) => ordered.flatMap((y) => {
      if (y === x || x.order === null || y.order === null) return [];
      const value = x.order.value - y.order.value;
      // Options take different figures only by rounding at TIE's edge (golden wider-edge-pooling-order); 4.3's smaller df.
      const df = Math.min(x.order.df, y.order.df);
      const half = tMultiple(df, values.confidence) * Math.sqrt(x.order.variance + y.order.variance);
      return [{ option: x.option, against: y.option, value, low: value - half, high: value + half, df }];
    }));
    // Section 5's "unless every compared option is the same": every usable episode of every compared option in the band
    // has one standing, so a mix is never the same (App Overwatch, #3191 comment 8228030633); not_known only when
    // nothing anywhere is known but past a limit (#3005 comment 8229971673, #3191 comment 8232384674). A not_ordered
    // option's word counts too: its limit could not be checked, so it can only stop a name (8233117649); one past its
    // limit does not.
    const words = new Set(members.filter((r) => compared.some((o) => o.option === r.key) || limitOf(r.key) === 'not_ordered')
      .map((r) => settingOf(r.episode.executionId)));
    const canBeNamed = (o: BandOption) => o.answer === 'after_better' && o.order !== null
      && (o.setting === 'shown_elsewhere' || (words.size === 1 && (!words.has('not_known') || nothingKnown)));
    const beats = (x: BandOption, y: BandOption) => differences.some((d) => d.option === x.option && d.against === y.option && d.low > 0);
    // A short band, or one with fewer than two options to compare, names nothing, so it cannot make the bands disagree.
    // Below, a short band also stops naming in every band (TOO_FEW_EPISODES), and so does any limit to confirm.
    const blocked = tooFewEpisodes.length > 0 || compared.length < 2;
    const leads = (x: BandOption) => compared.every((y) => y === x || beats(x, y));
    const winner = blocked ? undefined : compared.find((x) => canBeNamed(x) && leads(x));
    // What the band would name from its numbers alone, before the practice-only guard and ruling C's abstention. Bands
    // whose leaders differ disagree (8228030633).
    const leader = blocked ? undefined : compared.find((x) => x.order !== null && fromNumbers.get(x.option) === 'after_better' && leads(x));
    return { leader: leader?.option ?? null, band: {
      band,
      options,
      comparable: compared.map((o) => o.option),
      differences,
      tooFewEpisodes,
      leftOutForLimit: out,
      unconfirmed,
      named: winner?.option ?? null,
      comparedWith: winner ? compared.filter((o) => o !== winner).map((o) => o.option) : [],
    } };
  });
  const bands = built.map((b) => b.band);

  const confirm = [...new Set(bands.flatMap((b) => b.unconfirmed))].sort();
  const named = [...new Set(bands.flatMap((b) => (b.named === null ? [] : [b.named])))];
  let abstain: AbstainReason | null = null;
  if (unreadable.length > 0) abstain = 'INPUT_UNREADABLE';
  else if (new Set(ofKind.map((r) => r.key)).size < 2) abstain = 'FEWER_THAN_TWO_OPTIONS';
  else if (!bands.some((b) => b.options.length >= 2)) abstain = 'DIFFERENT_CONDITIONS';
  else if (confirm.length > 0) abstain = 'CONFIRM_LIMITS';
  // A band's named option is always its leader, so leaders that agree name at most one option.
  else if (new Set(built.flatMap((b) => (b.leader === null ? [] : [b.leader]))).size > 1) abstain = 'BANDS_DISAGREE';
  else if (bands.some((b) => b.comparable.length >= 2 && b.tooFewEpisodes.length > 0)) abstain = 'TOO_FEW_EPISODES';
  else if (named.length === 0) abstain = 'NO_CLEAR_DIFFERENCE';
  return {
    state: 'read',
    named: abstain === null ? named[0] : null,
    abstain,
    confirm,
    unreadable,
    spread,
    bands: abstain === null ? bands : bands.map((b) => ({ ...b, named: null, comparedWith: [] })),
    episodes,
  };
}
