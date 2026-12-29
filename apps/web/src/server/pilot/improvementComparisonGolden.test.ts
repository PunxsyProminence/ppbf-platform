/**
 * Golden vectors for the comparison (SHADOW item 21, slice 2b; docs/current/SHADOW_IMPROVE_DESIGN.md sections 3.2, 3.3,
 * 4.3 and 4.5; the arms of section 8, with (d) and (e) as App Overwatch defined them in #3005 comment 8188849183).
 *
 * The simulation (slice 3) will run a Python copy of improvementComparison.ts. This suite writes what the TypeScript gives
 * for a fixed set of made-up records to research/sim/golden/improvement_comparison.json and fails when the file no longer
 * matches. Each case's input is the episodes result buildEpisodes really returns for its records, so the copy is held to
 * inputs 2a can produce. Each case also carries what a person wrote down for it before the run (the named option or why
 * none, and some answers), so a wrong answer cannot be written into the file without this suite failing. No Python copy
 * exists yet: slice 3a adds it, with its section in research/sim/README.md.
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
} from './improvementComparison';
import { buildEpisodes, type EpisodeExecution, type EpisodesResult, type RecordedOption } from './improvementEpisodes';
import type { DualCriterionRule, SingleCaseDesignPolicy } from './patterns/inference/singleCase';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/improvement_comparison.json');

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
const CLEAR: OptionStanding = { limit: 'clear', setting: 'shown_elsewhere' };
const allClear = (...keys: string[]) => Object.fromEntries(keys.map((key) => [key, CLEAR]));

/** One piece of work: its option, five readings before, five after, its sessions and the days from first to last. */
interface Work { readonly option: RecordedOption; readonly before: readonly number[]; readonly after: readonly number[]; readonly sessions?: number; readonly days?: number }
const STRONG = { before: [2, 3, 2, 3, 2], after: [4, 5, 4, 5, 4] }; // change 2.0
const FLAT = { before: [3, 2, 3, 2, 3], after: [3, 2, 3, 3, 2] }; // change 0
const MODEST = { before: [2, 3, 2, 3, 2], after: [3, 2, 3, 3, 3] }; // change 0.4
const HARMFUL = { before: [4, 5, 4, 5, 4], after: [2, 3, 2, 3, 2] }; // change -2.0
const RISING = { before: [1, 2, 3, 4, 5], after: [5, 5, 5, 5, 5] }; // baseline already improving: ruling C abstains

const D = (n: number): string => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

/** Lays each piece of work in its own 40-day block, so every episode is usable and none touches another. */
function episodes(works: readonly Work[]): EpisodesResult {
  const readings: { day: string; value: number; observers: null }[] = [];
  const executions: EpisodeExecution[] = [];
  const askDays: string[] = [];
  works.forEach((work, i) => {
    const start = i * 40;
    const sessions = work.sessions ?? 2;
    const days = work.days ?? (sessions > 1 ? sessions - 1 : 0);
    const first = start + 6;
    const sessionDays = Array.from({ length: sessions }, (_, s) => D(s === sessions - 1 ? first + days : first + Math.min(s, days)));
    askDays.push(D(start));
    work.before.forEach((value, k) => readings.push({ day: D(start + 1 + k), value, observers: null }));
    work.after.forEach((value, k) => readings.push({ day: D(first + days + 1 + k), value, observers: null }));
    executions.push({
      id: `w${i + 1}`, adherence: 'delivered_as_planned', startDay: null, option: work.option, recordedDay: D(start),
      acceptance: { option: work.option, day: D(start) }, sessionDays, confounded: false,
    });
  });
  const result = buildEpisodes({ target: { kind: 'energy', better: 'increase', chosenDay: D(0), askDays, trigger: null }, readings, executions },
    { rule2: { version: 'strict' }, afterWithinDays: null });
  if (!result.episodes.every((e) => e.usable)) throw new Error('fixture: every episode must be usable');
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
}

interface GoldenCase {
  readonly id: string;
  readonly why: string;
  readonly episodes: EpisodesResult;
  readonly standings: Readonly<Record<string, OptionStanding>>;
  readonly values: ComparisonValues;
  readonly arms: ComparisonArms;
  readonly want: Want | { readonly throws: string };
}

const TWO = episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }]);
const PER_SESSION = episodes([{ option: A, ...STRONG, sessions: 10, days: 9 }, { option: B, before: [2, 3, 2, 3, 2], after: [3, 3, 3, 3, 3], sessions: 1 }]);
const PULL = episodes([{ option: A, ...STRONG }, ...Array.from({ length: 4 }, () => ({ option: B, before: [2, 3, 2, 3, 2], after: [3, 4, 3, 4, 3] }))]);
const SCATTER = episodes([
  { option: A, before: [2, 3, 2, 3, 2], after: [5, 5, 5, 5, 5] }, { option: A, before: [2, 3, 2, 3, 2], after: [2, 3, 2, 3, 2] },
  { option: B, ...FLAT }, { option: B, ...FLAT },
]);
const twoBands = (edges: number[]): ComparisonValues => ({ ...VALUES, bandEdges: { ...VALUES.bandEdges, sessions: edges } });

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
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE', answers: { [KA]: 'not_known', [KB]: 'either_way' } },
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
    standings: { ...allClear(KA, KB), [KC]: { limit: 'past_limit', setting: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC] },
  },
  {
    id: 'does-not-fit-left-out', why: 'the coach answered that C does not fit: treated like one past a limit',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT }, { option: C, ...STRONG }]),
    standings: { ...allClear(KA, KB), [KC]: { limit: 'does_not_fit', setting: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null, leftOutForLimit: [KC] },
  },
  {
    id: 'unconfirmed-blocks', why: 'B\'s heat or supervision limit is not confirmed: nothing is named until it is',
    episodes: TWO, standings: { [KA]: CLEAR, [KB]: { limit: 'unconfirmed', setting: 'shown_elsewhere' } }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB] },
  },
  {
    id: 'missing-standing-blocks', why: 'no standing given for B is an unconfirmed limit, never "none"',
    episodes: TWO, standings: { [KA]: CLEAR }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'CONFIRM_LIMITS', confirm: [KB] },
  },
  {
    id: 'unconfirmed-alone-in-band', why: 'an unconfirmed option with nothing to be compared with asks for no confirmation',
    episodes: episodes([{ option: A, ...STRONG }, { option: B, ...FLAT, sessions: 10 }]),
    standings: { [KA]: CLEAR, [KB]: { limit: 'unconfirmed', setting: 'shown_elsewhere' } }, values: twoBands([5]), arms: ARMS,
    want: { named: null, abstain: 'DIFFERENT_CONDITIONS', confirm: [] },
  },
  {
    id: 'practice-only-not-named', why: 'A\'s change was seen only where it was trained, and B\'s elsewhere',
    episodes: TWO, standings: { [KA]: { limit: 'clear', setting: 'practice_only' }, [KB]: CLEAR }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'setting-not-known-not-named', why: 'nobody knows where A\'s change was seen',
    episodes: TWO, standings: { [KA]: { limit: 'clear', setting: 'not_known' }, [KB]: CLEAR }, values: VALUES, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
  },
  {
    id: 'practice-only-all-same', why: 'every compared option is practice-only, so the guard does not apply',
    episodes: TWO, standings: { [KA]: { limit: 'clear', setting: 'practice_only' }, [KB]: { limit: 'clear', setting: 'practice_only' } }, values: VALUES, arms: ARMS,
    want: { named: KA, abstain: null },
  },
  {
    id: 'too-few-episodes', why: 'at least two episodes each: B has one, so A has nothing to be compared with',
    episodes: episodes([{ option: A, ...STRONG }, { option: A, ...STRONG }, { option: B, ...FLAT }]), standings: allClear(KA, KB),
    values: { ...VALUES, minEpisodesPerOption: 2 }, arms: ARMS,
    want: { named: null, abstain: 'NO_CLEAR_DIFFERENCE' },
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
    id: 'unreadable', why: 'an unreadable target is not known',
    episodes: buildEpisodes({ target: { kind: 'energy', better: null, chosenDay: null, askDays: [], trigger: null }, readings: [], executions: [] },
      { rule2: { version: 'strict' }, afterWithinDays: null }),
    standings: {}, values: VALUES, arms: ARMS, want: { named: null, abstain: 'INPUT_UNREADABLE' },
  },
  { id: 'pull-missing', why: 'K0 has no default', episodes: TWO, standings: {}, values: VALUES, arms: { ...ARMS, order: 'pulled' }, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'pull-on-other-arm', why: 'K0 belongs to the pulled arm only', episodes: TWO, standings: {}, values: VALUES, arms: { ...ARMS, pull: 2 }, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'allowance-below-one', why: 'the allowance is at least one', episodes: TWO, standings: {}, values: { ...VALUES, allowance: 0.5 }, arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
  { id: 'edges-not-ascending', why: 'band edges ascend', episodes: TWO, standings: {}, values: twoBands([5, 5]), arms: ARMS, want: { throws: 'COMPARISON_SETUP_INVALID' } },
];

/** Two-sided t multiples from the published table, to the digits it gives. */
const T_TABLE: readonly (readonly [number, number, number])[] = [
  [1, 0.95, 12.706205], [4, 0.95, 2.776445], [8, 0.9, 1.859548], [16, 0.9, 1.745884], [30, 0.99, 2.749996], [120, 0.95, 1.979930],
];

function run(c: GoldenCase): unknown {
  try {
    return compareOptions(c.episodes, c.standings, c.values, c.arms);
  } catch (error) {
    return { throws: (error as Error).message.split(':')[0] };
  }
}

function buildGolden(): string {
  const head = JSON.stringify({
    note: 'Golden vectors for compareOptions (apps/web/src/server/pilot/improvementComparison.ts), SHADOW item 21 slice 2b. Written by improvementComparisonGolden.test.ts; never edit by hand. Each input is what buildEpisodes returns for made-up records. Values and arms are fixtures chosen to land on a branch; none is approved. Options are keyed by optionKey. A case that throws gives the error code before its colon. Numbers are as JavaScript computes them; t_multiples come from the beta quantile.',
    answers: ANSWERS,
    not_known_reasons: NOT_KNOWN_REASONS,
    abstain_reasons: ABSTAIN_REASONS,
    t_multiples: T_TABLE.map(([df, confidence]) => ({ df, confidence, t: tMultiple(df, confidence) })),
  }).slice(0, -1);
  const lines = CASES.map((c) => JSON.stringify({ id: c.id, why: c.why, input: { episodes: c.episodes, standings: c.standings, values: c.values, arms: c.arms }, expected: run(c) }));
  return `${head},\n"cases": [\n${lines.join(',\n')}\n]}\n`;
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

  it('the t multiples match the published table', () => {
    for (const [df, confidence, t] of T_TABLE) expect(tMultiple(df, confidence)).toBeCloseTo(t, 5);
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
  });

  it('case ids are unique, and the cases reach every answer and every reason no option is named', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    const results = CASES.map(run).filter((r): r is ReturnType<typeof compareOptions> => !('throws' in (r as object)));
    const answers = results.flatMap((r) => [...r.bands.flatMap((b) => b.options.map((o) => o.answer)), ...r.episodes.map((e) => e.answer)]);
    expect([...new Set(answers)].sort()).toEqual([...ANSWERS].sort());
    const reasons = results.flatMap((r) => [...r.bands.flatMap((b) => b.options.flatMap((o) => o.reasons)), ...r.episodes.flatMap((e) => e.reasons)]);
    // INPUT_UNREADABLE is the whole comparison's, never an option's.
    expect([...new Set(reasons)].sort()).toEqual(NOT_KNOWN_REASONS.filter((reason) => reason !== 'INPUT_UNREADABLE').sort());
    expect([...new Set(results.map((r) => r.abstain).filter((a) => a !== null))].sort()).toEqual([...ABSTAIN_REASONS].sort());
  });
});
