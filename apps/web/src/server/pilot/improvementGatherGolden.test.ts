/**
 * Golden vectors for "Gather options" (docs/current/SHADOW_IMPROVE_DESIGN.md section 5; slice 11 of section 10):
 * gatherImprovementOptions (improvementGather.ts), with checkImprovementLimits (slice 1) behind it.
 *
 * This suite writes the TypeScript answers for a fixed set of made-up rows to research/sim/golden/improvement_gather.json
 * and fails when the file no longer matches. Same pattern as improvementLimitsGolden.test.ts.
 *
 * NO POLICY LIVES HERE. Every drill, code, limit and id below is made up to reach a branch or an edge.
 *
 * Regenerate after a deliberate change to the module:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementGatherGolden
 * and commit the file with the change.
 */

import fs from 'node:fs';
import path from 'node:path';

import type { ContactStage } from './athleteContactCaps';
import {
  DELIVERIES,
  type GatherDrill,
  type GatherEarlierWork,
  type GatherInput,
  type GatherTemplate,
  gatherImprovementOptions,
  gatherOptionKey,
  type OptionIdentity,
} from './improvementGather';
import { SCALE_LEVELS, type ScaleLevel } from './improvementLimits';
import type { ShadowAthleteLimits } from './shadowContextBuilder';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_gather.json');

type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase { readonly id: string; readonly covers: string; readonly input: GatherInput }

// ── made-up limits ──
const SET_AT = '2026-12-01T15:00:00.000Z';
type MinorLimits = Exclude<ShadowAthleteLimits['minorLimits'], 'unavailable'>;
type Cap = NonNullable<Exclude<ShadowAthleteLimits['contactCap'], 'unavailable'>>;
const HEAT = { limit_id: 'fake-heat-11', value_number: 20, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const CUT = { limit_id: 'fake-cut-11', value_number: 3, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const SUPERVISION = { limit_id: 'fake-sup-11', value_number: null, value_text: 'made-up supervision words', set_at: SET_AT, set_by_role: 'coach' as const };
const NO_LIMITS: MinorLimits['limits'] = { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null };
const ALL_LIMITS: MinorLimits['limits'] = { heat_exposure_minutes_per_session: HEAT, weight_cut_max_percent_body_weight: CUT, supervision: SUPERVISION };
const cap = (highest: ContactStage, most: number | null): Cap => ({
  cap_id: 'fake-cap-11', highest_allowed_stage: highest, max_hard_open_sessions_per_7_days: most, set_at: SET_AT, set_by_role: 'coach' });
const reading = (minor: boolean, limits: Partial<MinorLimits['limits']>, contactCap: ShadowAthleteLimits['contactCap']): ShadowAthleteLimits => ({
  athleteId: 'fake-athlete', minorLimits: { athleteIsMinor: minor, limits: { ...NO_LIMITS, ...limits } }, contactCap });
const minor = (contactCap: ShadowAthleteLimits['contactCap'] = cap('open_sparring', 2), limits: Partial<MinorLimits['limits']> = {}) =>
  reading(true, { ...ALL_LIMITS, ...limits }, contactCap);
const adult = (limits: Partial<MinorLimits['limits']> = {}) => reading(false, limits, null);

// ── made-up library ──
const CODE = 'SK-FAKE-01';
const OTHER = 'SK-FAKE-02';
const OLD = '2026-11-01T00:00:00.000Z';
const levels = (contact: Partial<Record<ScaleLevel, string>> = {}, state: Partial<Record<ScaleLevel, string>> = {}) =>
  SCALE_LEVELS.map((level) => ({ scale_level: level, contact_level: contact[level] ?? 'none', authoring_state: state[level] ?? 'authored' }));
const drill = (lineage: string, over: Partial<GatherDrill> = {}): GatherDrill => {
  const version = over.version ?? 1;
  return {
    drill_id: `lib-${lineage}-v${version}`, lineage_id: lineage, version, superseded_at: null, name: `Drill ${lineage}`, discipline: 'boxing',
    skill_id: OTHER, contact_level: 'none', requires_coach_authorization: false, active: true, scale_levels: levels(),
    stop_rules: [{ stop_rule_id: `stop-${lineage}`, condition_text: 'made-up stop rule', rule_kind: 'pain', origin: 'drill' }],
    universal_stop_rules: [], cues: [{ cue_text: 'made-up library cue' }], secondary_skills: [],
    field_drafts: { skill_id: false, scale_levels: { A: false, B: false, C: false } },
    ...over,
  };
};
const runs = (d: GatherDrill, over: { active?: boolean; cues?: string[] | null } = {}) => ({
  reference_lineage_id: d.lineage_id, reference_version: d.version, active: true, cues: ['made-up gym cue'], ...over });
const link = (drillLineage: string, easierLineage: string, removedAt: string | null = null) => ({
  drill_lineage_id: drillLineage, easier_lineage_id: easierLineage, removed_at: removedAt });
const step = (ordinal: number, d: GatherDrill | null, level: ScaleLevel | null = null, contact = 'none'): GatherTemplate['items'][number] => ({
  ordinal, drill_id: d?.drill_id ?? null, drill_lineage_id: d?.lineage_id ?? null, free_text_drill: d ? null : 'made-up typed step',
  scale_level: level, contact_level: contact });
const template = (lineage: string, items: GatherTemplate['items'], over: Partial<GatherTemplate> = {}): GatherTemplate => ({
  lineage_id: lineage, version: 1, name: `Workout ${lineage}`, active: true, superseded_at: null, requires_coach_authorization: false, items, ...over });
const did = (d: GatherDrill | null, level: ScaleLevel | null, delivery: (typeof DELIVERIES)[number] = 'delivered') => ({
  option: d === null ? null : { kind: 'drill' as const, lineage: d.lineage_id, version: d.version, demandLevel: level }, delivery });
const read = (...executions: Array<{ option: OptionIdentity | null; delivery: (typeof DELIVERIES)[number] }>): GatherEarlierWork => ({ state: 'read', executions });

const JAB = drill('jab', { skill_id: CODE, name: 'Jab on the line' });
const SEC = drill('sec', { secondary_skills: [{ skill_id: CODE }], name: 'Hook with a jab finish', field_drafts: undefined });
const EASY = drill('easy', { name: 'Shadow jab, slow' });
const OUT = drill('out', { name: 'Hook bag rounds' });
const HARD = drill('hard', { name: 'Jab under pressure', contact_level: 'light_technical' });
const GONE = drill('gone', { active: false, name: 'Withdrawn drill' });

const base = (over: Partial<GatherInput> = {}): GatherInput => ({
  target: { kind: 'behaviour', behaviourKey: 'bk_fake11', skillId: CODE }, harderThan: null,
  limits: { reading: adult(), hardOpenDaysIn7: 0 }, drills: [JAB], gymDrills: [], easierLinks: [], templates: [],
  earlierWork: read(), uncodedDrills: 0, ...over,
});
const jabUpToC = drill('jab', { skill_id: CODE, name: 'Jab on the line', scale_levels: levels({ B: 'light_technical', C: 'controlled_sparring' }) });
const JAB1 = drill('jab', { skill_id: CODE, superseded_at: OLD, name: 'Jab on the line' });
const JAB2 = drill('jab', { skill_id: CODE, version: 2, name: 'Jab on the line' });
const OUT1 = drill('out', { superseded_at: OLD, name: 'Hook bag rounds' });
const OUT2 = drill('out', { version: 2, name: 'Hook bag rounds' });
const COND = drill('cond', { skill_id: CODE, discipline: 'conditioning', cues: [], name: 'Skipping rounds' });
const TWO1 = drill('two', { skill_id: CODE, superseded_at: OLD });
const TWO2 = drill('two', { skill_id: CODE, version: 2 });
const NUL = drill('nul', { skill_id: CODE, name: 'Jab, gym drill with no cue list' });
/** JSON cannot hold undefined: the heat row is left out of the record, so the key is absent. */
const omitHeat = (limits: ShadowAthleteLimits): ShadowAthleteLimits => {
  const minorLimits = limits.minorLimits as MinorLimits;
  const { heat_exposure_minutes_per_session: _heat, ...rest } = minorLimits.limits; // eslint-disable-line @typescript-eslint/no-unused-vars
  return { ...limits, minorLimits: { ...minorLimits, limits: rest as MinorLimits['limits'] } };
};

const CASES: readonly GoldenCase[] = [
  { id: 'stop-minor-limit-missing', covers: 'a minor with a limit missing: stopped, the limit named, nothing listed',
    input: base({ limits: { reading: minor(undefined, { heat_exposure_minutes_per_session: null }), hardOpenDaysIn7: 0 } }) },
  { id: 'stop-minor-cap-missing', covers: 'a minor with no contact cap: stopped as not set',
    input: base({ limits: { reading: minor(null), hardOpenDaysIn7: 0 } }) },
  { id: 'stop-minor-limit-unreadable', covers: 'a minor whose supervision words are blank: unreadable is never "none"',
    input: base({ limits: { reading: minor(undefined, { supervision: { ...SUPERVISION, value_text: ' ' } }), hardOpenDaysIn7: 0 } }) },
  { id: 'stop-refused', covers: 'a reading that was refused: stopped, nothing said about limits',
    input: base({ limits: { reading: null, hardOpenDaysIn7: null } }) },
  { id: 'usual-list', covers: 'primary and secondary code, an easier link, a removed link, a withdrawn linked drill, a workout with a typed step, '
      + 'a workout on an unmatched drill, the uncoded count, nothing tried yet; a minor with every limit set',
    input: base({ limits: { reading: minor(), hardOpenDaysIn7: 0 }, drills: [JAB, SEC, EASY, OUT, GONE],
      gymDrills: [runs(JAB), runs(EASY, { cues: [] })],
      easierLinks: [link('jab', 'easy'), link('jab', 'out', SET_AT), link('jab', 'gone')],
      templates: [template('t-jab', [step(1, JAB, 'A'), step(2, null)]), template('t-out', [step(1, OUT, 'B')]), template('t-easy', [step(1, EASY, 'B')])],
      uncodedDrills: 4 }) },
  { id: 'past-limit', covers: 'level C passes the highest stage a coach set: listed under its own heading, with a workout at C',
    input: base({ limits: { reading: minor(cap('light_technical', 2)), hardOpenDaysIn7: 0 }, drills: [jabUpToC],
      templates: [template('t-jab', [step(1, jabUpToC, 'C')])] }) },
  { id: 'past-limit-7-day', covers: 'a sparring level would pass the 7-day number; level A does not',
    input: base({ limits: { reading: minor(cap('open_sparring', 1)), hardOpenDaysIn7: 1 }, drills: [jabUpToC] }) },
  { id: 'minor-no-7-day-number', covers: 'a minor with no 7-day number: sparring levels not ordered, still listed, and the number asked for',
    input: base({ limits: { reading: minor(cap('open_sparring', null)), hardOpenDaysIn7: 0 }, drills: [jabUpToC] }) },
  { id: 'adult-heat-unreadable', covers: 'an adult whose heat number cannot be read: not ordered, and never shown as "not set"',
    input: base({ limits: { reading: adult({ heat_exposure_minutes_per_session: { ...HEAT, value_number: 'twenty' as unknown as number } }), hardOpenDaysIn7: 0 } }) },
  { id: 'uncoded-library', covers: 'a library with no skill codes: nothing matched, the count given, workouts on them not listed',
    input: base({ drills: [drill('a', { skill_id: null }), drill('b', { skill_id: null }), drill('c', { skill_id: null })],
      templates: [template('t-a', [step(1, drill('a', { skill_id: null }), 'A')])], uncodedDrills: 3 }) },
  { id: 'energy', covers: 'energy: no drill or workout matched, and earlier work for energy cannot be identified yet',
    input: base({ target: { kind: 'energy' }, drills: [JAB], templates: [template('t-jab', [step(1, JAB, 'A')])],
      earlierWork: { state: 'cannot_be_identified' } }) },
  { id: 'energy-earlier-work', covers: 'energy with earlier work read: only that work is listed',
    input: base({ target: { kind: 'energy' }, drills: [JAB, OUT], earlierWork: read(did(OUT, 'B')) }) },
  { id: 'harder', covers: 'a harder option: the link read the other way, the next level, workouts on a harder drill or at the next level; '
      + 'a step with no level, at C, or on an easier drill does not count, and the code match is not used',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' }, drills: [JAB, EASY, HARD, SEC],
      easierLinks: [link('jab', 'easy'), link('hard', 'jab')], earlierWork: { state: 'not_read_yet' },
      templates: [template('t-hard', [step(1, HARD)]), template('t-next', [step(1, JAB, 'B')]), template('t-null', [step(1, JAB)]),
        template('t-c', [step(1, JAB, 'C')]), template('t-easy', [step(1, EASY, 'A')])] }) },
  { id: 'harder-at-c', covers: 'harder than level C: no level above it, the harder link still listed, a step at C not counted',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'C' }, drills: [JAB, HARD], easierLinks: [link('hard', 'jab')],
      templates: [template('t-c', [step(1, JAB, 'C')])] }) },
  { id: 'harder-level-not-on-drill', covers: 'the next level is not on the drill: said, not filled in',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' }, drills: [drill('jab', { skill_id: CODE, scale_levels: levels().slice(0, 1) })] }) },
  { id: 'earlier-work-versions', covers: 'work done on an older version the gym still runs, on one that can no longer be picked, on a withdrawn lineage, '
      + 'on an older workout version; a row that names no option; every delivery state',
    input: base({ drills: [JAB1, JAB2, OUT1, OUT2, GONE], gymDrills: [runs(JAB1)],
      templates: [template('t-jab', [step(1, JAB1, 'B')], { active: false, superseded_at: OLD }), template('t-jab', [step(1, JAB2, 'B')], { version: 2 }),
        template('t-out', [step(1, OUT2, 'A')])],
      earlierWork: read(did(JAB1, 'B'), did(JAB1, 'B'), did(JAB1, 'B', 'planned'), did(JAB1, 'B', 'unknown'), did(OUT1, 'A', 'not_delivered'),
        did(GONE, 'A'), did(null, null, 'unknown'),
        { option: { kind: 'workout', lineage: 't-jab', version: 1, demandLevel: null }, delivery: 'delivered' }) }) },
  { id: 'gym-standings', covers: "the gym's own cues decide the cue rule, a conditioning drill needs none, a retired drill, another version run",
    input: base({ drills: [JAB, SEC, COND, TWO2, NUL], gymDrills: [runs(JAB, { cues: [] }), runs(SEC, { active: false }), runs(COND, { cues: null }), runs(TWO1),
      runs(NUL, { cues: null })] }) },
  { id: 'marks', covers: 'a drafted skill code and level texts, a scaffold, and marks that were not checked',
    input: base({ drills: [drill('s5', { skill_id: CODE, field_drafts: { skill_id: true, scale_levels: { A: true, B: null } },
      scale_levels: levels({}, { A: 'scaffold_needs_coach_review', B: 'literature_grounded_draft' }) }), SEC,
      drill('secd', { secondary_skills: [{ skill_id: CODE }], name: 'Hook, jab second' })] }) },
  { id: 'earlier-work-level-not-recorded', covers: "work on a drill at no recorded level: that drill's levels are not known, another drill's are not tried yet",
    input: base({ drills: [JAB, SEC], earlierWork: read(did(JAB, null)) }) },
  { id: 'adult-limit-rows-omitted-or-blank', covers: 'an adult whose heat row is left out and whose supervision words are blank: not read, never "not set"',
    input: base({ limits: { reading: omitHeat(adult({ supervision: { ...SUPERVISION, value_text: '  ' } })), hardOpenDaysIn7: 0 } }) },
  { id: 'found-three-ways', covers: 'one option found by code, by an easier link and as earlier work: one row with every way',
    input: base({ drills: [JAB, SEC], easierLinks: [link('jab', 'sec')], earlierWork: read(did(SEC, 'A')) }) },
  { id: 'untried-above-done-before', covers: 'an option not tried yet sorts by its name, above one done before, never below it',
    input: base({ drills: [JAB, drill('zig', { skill_id: CODE, name: 'Zigzag jab' })], earlierWork: read(did(drill('zig'), 'A')) }) },
  { id: 'drill-text-passes-through', covers: "a drill's own words are shown as written, whatever they say",
    input: base({ drills: [drill('own', { skill_id: CODE, name: 'Best ready drill: it worked, proved, failed (recommended)',
      stop_rules: [{ stop_rule_id: 'stop-own', condition_text: 'Stop when the athlete is not ready', rule_kind: 'other', origin: 'drill' }] })] }) },
  { id: 'throws-duplicate-drill', covers: 'one drill version twice', input: base({ drills: [JAB, JAB] }) },
  { id: 'throws-duplicate-template', covers: 'one workout version twice',
    input: base({ templates: [template('t-jab', [step(1, JAB, 'A')]), template('t-jab', [step(1, JAB, 'A')])] }) },
  { id: 'throws-step-drill', covers: "a listed workout's step names a drill not supplied",
    input: base({ templates: [template('t-jab', [{ ...step(1, JAB, 'A'), drill_id: 'lib-missing' }])] }) },
  { id: 'throws-earlier-work', covers: 'earlier work names a drill not supplied', input: base({ earlierWork: read(did(OUT, 'A')) }) },
  { id: 'throws-delivery', covers: 'earlier work with a delivery state that is not one',
    input: base({ earlierWork: read({ ...did(JAB, 'A'), delivery: 'done' as 'delivered' }) }) },
  { id: 'throws-linked-drill', covers: 'a live easier link names a lineage with no version supplied', input: base({ easierLinks: [link('jab', 'missing')] }) },
  { id: 'throws-uncoded-count', covers: 'the uncoded count is not a whole number', input: base({ uncodedDrills: Number.NaN }) },
  { id: 'throws-step-lineage', covers: "a step's drill is of another lineage than the step says",
    input: base({ templates: [template('t-jab', [{ ...step(1, JAB, 'A'), drill_lineage_id: 'jab' }, { ...step(2, JAB, 'A'), drill_lineage_id: 'other' }])] }) },
  { id: 'throws-harder-than', covers: 'a harder option for a drill not supplied',
    input: base({ harderThan: { lineage: 'missing', version: 1, demandLevel: 'A' } }) },
];

const THROWS = ['duplicate_drill_version', 'duplicate_template_version', 'step_drill_not_supplied', 'earlier_work_not_supplied',
  'earlier_work_delivery', 'harder_than_not_supplied', 'linked_drill_not_supplied', 'uncoded_drills_not_counted'];

function run(c: GoldenCase): unknown {
  try {
    return gatherImprovementOptions(c.input);
  } catch (error) {
    // The module's own throws are answers; any other is a fault and fails the suite.
    if (error instanceof Error && THROWS.includes(error.message)) return { throws: error.message };
    throw error;
  }
}

const OUTCOMES = CASES.map((c) => ({ ...c, expected: JSON.parse(JSON.stringify(run(c))) as Out }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['improvementGather.ts', 'improvementLimits.ts', '../../lib/drillCueRule.ts'].map((file) => path.posix.join('apps/web/src/server/pilot', file)),
    generatedBy: 'apps/web/src/server/pilot/improvementGatherGolden.test.ts',
    note: 'Synthetic fixtures: made-up drills, codes, limits and records. A key left out of an input is absent, never null. '
      + '{"throws": message} is an answer: the call throws an Error with that message.',
    tolerance: { relative: 0, absolute: 0 },
  }).slice(0, -1);
  return `${head},\n"cases": [\n${OUTCOMES.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`;
}

describe('gather options golden vectors', () => {
  const text = buildGolden();
  const listed = OUTCOMES.filter((c) => c.expected.kind === 'listed');
  const all = (out: Out): Out[] => [...out.options, ...out.pastALimit];
  const options = listed.flatMap((c) => all(c.expected));
  const facts = [...options.map((o) => o.drill), ...options.flatMap((o) => (o.workout?.steps ?? []).map((s: Out) => s.drill))].filter(Boolean);

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach both stops, every way, standing, note, earlier state, limit status and throw', () => {
    const uniq = (values: unknown[]) => [...new Set(values)].sort();
    expect(uniq(OUTCOMES.filter((c) => c.expected.kind === 'stopped').map((c) => c.expected.reason))).toEqual(['limits_not_set', 'limits_unavailable']);
    expect(uniq(options.flatMap((o) => o.reasons.map((r: Out) => r.via))))
      .toEqual(['earlier_work', 'easier_link', 'harder_link', 'next_demand_level', 'skill_code', 'workout_step']);
    expect(uniq(options.flatMap((o) => o.reasons.filter((r: Out) => r.via === 'skill_code').map((r: Out) => r.code)))).toEqual(['primary', 'secondary']);
    expect(uniq(facts.map((f) => f.gym))).toEqual(['cannot_be_picked', 'not_in_gym_drills_yet', 'retired_by_gym', 'runs_another_version', 'runs_this_version']);
    expect(uniq(listed.flatMap((c) => c.expected.notes.map((n: Out) => n.note)))).toEqual(['earlier_work_cannot_be_identified', 'earlier_work_names_no_option',
      'earlier_work_no_current_version', 'earlier_work_not_read_yet', 'energy_has_no_skill_code', 'linked_drill_has_no_current_version',
      'next_demand_level_not_on_drill', 'no_demand_level_above', 'uncoded_drills']);
    expect(uniq(options.map((o) => `${o.earlier.state}:${o.earlier.why ?? ''}`)))
      .toEqual(['not_known:not_read_yet', 'not_known:some_work_names_no_level', 'not_known:some_work_names_no_option', 'not_tried_yet:', 'recorded:']);
    expect(uniq(options.map((o) => o.limits.status))).toEqual(['clear', 'confirm_first', 'not_ordered', 'past_limit']);
    expect(uniq(facts.flatMap((f) => [f.skillCode.primaryMark, f.levelMark?.mark]).filter(Boolean))).toEqual(['draft', 'not_checked', 'not_draft']);
    const codeReasons = options.flatMap((o) => o.reasons.filter((r: Out) => r.via === 'skill_code').map((r: Out) => ({ ...r, primaryMark: o.drill.skillCode.primaryMark })));
    // drillFieldDrafts marks the primary code only: a secondary match is never shown as reviewed, whatever the primary's mark.
    expect(uniq(codeReasons.filter((r) => r.code === 'secondary').map((r) => `${r.mark}<${r.primaryMark}`))).toEqual(['not_checked<not_checked', 'not_checked<not_draft']);
    expect(codeReasons.filter((r) => r.code === 'primary' && r.mark !== r.primaryMark)).toEqual([]);
    expect(uniq(OUTCOMES.flatMap((c) => (c.expected.kind === 'listed' ? [c.expected.coachSet.heat, c.expected.coachSet.supervision] : []))
      .map((v) => (typeof v === 'string' ? v : 'set')))).toEqual(['not_read', 'not_set', 'set']);
    expect(uniq(OUTCOMES.map((c) => c.expected.throws).filter(Boolean))).toEqual([...THROWS].sort());
  });

  it('every listed option has its own key, built from its identity, and sits under the heading its limits give it', () => {
    for (const { id, expected } of listed) {
      const keys = all(expected).map((o) => o.key);
      expect([id, new Set(keys).size]).toEqual([id, keys.length]);
      for (const o of all(expected)) expect([id, o.key]).toEqual([id, gatherOptionKey(o.identity)]);
      expect([id, expected.options.filter((o: Out) => o.limits.status === 'past_limit')]).toEqual([id, []]);
      expect([id, expected.pastALimit.filter((o: Out) => o.limits.status !== 'past_limit')]).toEqual([id, []]);
    }
    expect(listed.some((c) => c.expected.pastALimit.length > 0 && c.expected.options.length > 0)).toBe(true);
  });

  it('"not tried yet" is said only when earlier work was read and every row of it names an option', () => {
    for (const { id, input, expected } of listed) {
      const work = input.earlierWork;
      const fullyRead = work.state === 'read' && work.executions.every((e) => e.option !== null);
      for (const o of all(expected).filter((option) => option.earlier.state === 'not_tried_yet')) expect([id, o.key, fullyRead]).toEqual([id, o.key, true]);
    }
  });

  it('each list is in name order, then key, whatever was tried: "not tried yet" is never placed below', () => {
    for (const { id, expected } of listed) {
      for (const list of [expected.options, expected.pastALimit] as Out[][]) {
        const sorted = [...list].sort((a, b) => (a.name !== b.name ? (a.name < b.name ? -1 : 1) : a.key < b.key ? -1 : 1));
        expect([id, list.map((o) => o.key)]).toEqual([id, sorted.map((o) => o.key)]);
      }
    }
    expect(listed.some(({ expected }) => {
      const states = (expected.options as Out[]).map((o) => o.earlier.state);
      return states.indexOf('not_tried_yet') >= 0 && states.indexOf('recorded') > states.indexOf('not_tried_yet');
    })).toBe(true);
  });

  it('the answer does not depend on the order of any input list', () => {
    for (const c of OUTCOMES.filter((o) => o.expected.throws === undefined)) {
      const { input } = c;
      const work = input.earlierWork;
      const reversed: GatherInput = {
        ...input, drills: [...input.drills].reverse(), gymDrills: [...input.gymDrills].reverse(), easierLinks: [...input.easierLinks].reverse(),
        templates: [...input.templates].reverse(), earlierWork: work.state === 'read' ? { state: 'read', executions: [...work.executions].reverse() } : work,
      };
      expect([c.id, JSON.parse(JSON.stringify(gatherImprovementOptions(reversed)))]).toEqual([c.id, c.expected]);
    }
  });

  it("a drill's own words pass through as written", () => {
    const own = OUTCOMES.find((c) => c.id === 'drill-text-passes-through')?.expected as Out;
    expect(all(own).map((o) => o.name)).toEqual(['Best ready drill: it worked, proved, failed (recommended)', 'Best ready drill: it worked, proved, failed (recommended)',
      'Best ready drill: it worked, proved, failed (recommended)']);
    expect(all(own)[0].drill.stopRules[0].condition_text).toBe('Stop when the athlete is not ready');
  });
});
