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
import { PARKED_DRILL_LINEAGES } from './parkedDrills';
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
const runs = (d: GatherDrill, over: { drill_id?: string; active?: boolean; cues?: string[] | null } = {}) => ({
  drill_id: `gym-${d.lineage_id}-v${d.version}`, reference_lineage_id: d.lineage_id, reference_version: d.version, active: true, cues: ['made-up gym cue'],
  ...over });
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
const didWorkout = (t: GatherTemplate, delivery: (typeof DELIVERIES)[number] = 'delivered') => ({
  option: { kind: 'workout' as const, lineage: t.lineage_id, version: t.version, demandLevel: null }, delivery });

const JAB = drill('jab', { skill_id: CODE, name: 'Jab on the line' });
const SEC = drill('sec', { secondary_skills: [{ skill_id: CODE }], name: 'Hook with a jab finish', field_drafts: undefined });
const EASY = drill('easy', { name: 'Shadow jab, slow' });
const OUT = drill('out', { name: 'Hook bag rounds' });
const HARD = drill('hard', { name: 'Jab under pressure', contact_level: 'light_technical' });
const GONE = drill('gone', { active: false, name: 'Withdrawn drill' });
/** On a real hidden lineage (parkedDrills.ts), so the engine's own list decides. */
const HIDDEN = drill(Object.keys(PARKED_DRILL_LINEAGES)[0], { skill_id: CODE, name: 'Hidden drill' });

const base = (over: Partial<GatherInput> = {}): GatherInput => ({
  target: { kind: 'behaviour', behaviourKey: 'bk_fake11', skillId: CODE }, harderThan: null,
  limits: { reading: adult(), hardOpenDaysIn7: 0 }, drills: [JAB], gymDrills: [], easierLinks: [], templates: [],
  earlierWork: read(), uncodedDrills: 0, ...over,
});
const jabUpToC = drill('jab', { skill_id: CODE, name: 'Jab on the line', scale_levels: levels({ B: 'light_technical', C: 'controlled_sparring' }) });
const JAB1 = drill('jab', { skill_id: CODE, superseded_at: OLD, name: 'Jab on the line' });
const JAB_AB = drill('jab', { skill_id: CODE, name: 'Jab on the line', scale_levels: levels().slice(0, 2) });
const JAB_NONE = drill('jab', { skill_id: CODE, name: 'Jab on the line', scale_levels: [] });
const JAB_NONE1 = drill('jab', { skill_id: CODE, superseded_at: OLD, name: 'Jab on the line', scale_levels: [] });
const JAB_NONE2 = drill('jab', { skill_id: CODE, version: 2, name: 'Jab on the line', scale_levels: [] });
const T_NONE = template('t-w', [step(1, JAB_NONE, 'A')]);
const T_NONE_ANY = template('t-w', [step(1, JAB_NONE, null)]);
// A workout with one step typed in words (no drill), and a current workout with a step on jab.
const T_TYPED = template('t-typed', [step(1, null)]);
const T_JAB = template('t-jab', [step(1, JAB, 'A')]);
// A workout withdrawn since, with a step on jab at A and two steps typed in words.
const T_GONE_TYPED = template('t-gone-typed', [step(1, JAB, 'A'), step(2, null), step(3, null)], { active: false });
const TG1 = template('t-g', [step(1, JAB, 'A')], { superseded_at: OLD });
const TG2 = template('t-g', [step(1, JAB, 'A')], { version: 2 });
const JAB2 = drill('jab', { skill_id: CODE, version: 2, name: 'Jab on the line' });
const OUT1 = drill('out', { superseded_at: OLD, name: 'Hook bag rounds' });
const OUT2 = drill('out', { version: 2, name: 'Hook bag rounds' });
const COND = drill('cond', { skill_id: CODE, discipline: 'conditioning', cues: [], name: 'Skipping rounds' });
const TWO1 = drill('two', { skill_id: CODE, superseded_at: OLD });
const TWO2 = drill('two', { skill_id: CODE, version: 2 });
const NUL = drill('nul', { skill_id: CODE, name: 'Jab, gym drill with no cue list' });
const S5 = drill('s5', { skill_id: CODE, field_drafts: { skill_id: true, scale_levels: { A: true, B: null } },
  scale_levels: levels({}, { A: 'scaffold_needs_coach_review', B: 'literature_grounded_draft' }) });
// Ruling 8231072103 point 2: older versions, each with the current one beside it.
const J1 = drill('jab', { skill_id: CODE, superseded_at: OLD, name: 'Jab on the line' });
const J2 = drill('jab', { skill_id: CODE, version: 2, superseded_at: OLD, name: 'Jab on the line' });
const J3 = drill('jab', { skill_id: CODE, version: 3, name: 'Jab on the line' });
const UNC1 = drill('unc', { skill_id: null, superseded_at: OLD, name: 'Slip rope rounds' });
const UNC2 = drill('unc', { skill_id: null, version: 2, name: 'Slip rope rounds' });
const LVL1 = drill('lvl', { skill_id: null, superseded_at: OLD, name: 'Pad rounds' });
const LVL2 = drill('lvl', { skill_id: null, version: 2, name: 'Pad rounds', scale_levels: levels().slice(0, 2) });
const TW1 = template('t-w', [step(1, null)], { active: false, superseded_at: OLD });
const TW2 = template('t-w', [step(1, null)], { version: 2 });
const UP = drill('up', { skill_id: CODE, name: 'Jab up to sparring', scale_levels: levels({ B: 'light_technical', C: 'controlled_sparring' }) });
const SPAR = drill('spo', { name: 'Bag rounds at a sparring level', scale_levels: levels({ A: 'controlled_sparring', B: 'controlled_sparring', C: 'controlled_sparring' }) });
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
    input: base({ drills: [S5, SEC, drill('secd', { secondary_skills: [{ skill_id: CODE }], name: 'Hook, jab second' })],
      templates: [template('t-s5', [step(1, S5)])] }) },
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
  // App Overwatch's ruling 8231072103 on #3212, one case or more for each point.
  { id: 'newer-version-earlier-work', covers: 'work on older versions: each stays as recorded, with the current version beside it at the same level, '
      + 'no work moved to it; the newer version without that level said in a note; an older workout with its current one',
    input: base({ drills: [JAB, UNC1, UNC2, LVL1, LVL2], gymDrills: [runs(UNC2)], templates: [TW1, TW2],
      earlierWork: read(did(UNC1, 'B'), did(LVL1, 'C'), didWorkout(TW1)) }) },
  { id: 'harder-older-version', covers: 'harder than an older version: its next level and the current version\'s, and a step on the current drill matches '
      + 'by version and level, never by lineage alone',
    input: base({ harderThan: { lineage: 'jab', version: 2, demandLevel: 'A' }, drills: [J1, J2, J3], gymDrills: [runs(J2)],
      templates: [template('t-v1b', [step(1, J1, 'B')]), template('t-v2b', [step(1, J2, 'B')]), template('t-v3b', [step(1, J3, 'B')]),
        template('t-v3c', [step(1, J3, 'C')]), template('t-v3none', [step(1, J3)])] }) },
  { id: 'harder-newer-lacks-level', covers: 'harder than an older version whose current version lacks the next level: said, not filled in',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' },
      drills: [J1, drill('jab', { skill_id: CODE, version: 2, name: 'Jab on the line', scale_levels: levels().slice(0, 1) })] }) },
  { id: 'harder-withdrawn-drill-work-counted', covers: 'harder than a withdrawn drill the athlete did: its work is counted before it is listed, '
      + 'so the next level reads as recorded, never as not tried yet',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'A' }, drills: [drill('jab', { skill_id: CODE, active: false, name: 'Jab on the line' })],
      gymDrills: [runs(JAB, { active: false })], earlierWork: read(did(JAB, 'A'), did(JAB, 'B'), did(JAB, 'B')) }) },
  { id: 'done-in-a-workout', covers: 'a drill done inside a workout, at its level or at no level, reads not known; planned work in a workout does not count',
    input: base({ drills: [JAB, SEC],
      templates: [template('t-a', [step(1, JAB, 'A')]), template('t-any', [step(1, SEC)]), template('t-c', [step(1, JAB, 'C')])],
      earlierWork: read(didWorkout(template('t-a', [])), didWorkout(template('t-any', []), 'unknown'), didWorkout(template('t-c', []), 'planned')) }) },
  { id: 'earlier-work-not-done-and-gym-run', covers: 'planned and undelivered work counted, not listed; a withdrawn lineage the gym runs at that exact version '
      + 'listed; one the gym runs at another version, and a replaced version with no current one, counted',
    input: base({ drills: [JAB, drill('pl', { skill_id: null }), drill('nd', { skill_id: null }), drill('wd', { skill_id: null, active: false }),
      drill('wd2', { skill_id: null, version: 2, active: false }), drill('rep', { skill_id: null, superseded_at: OLD }),
      drill('rep', { skill_id: null, version: 2, active: false })],
      gymDrills: [runs(drill('wd')), runs(drill('wd2'))],
      earlierWork: read(did(drill('pl'), 'A', 'planned'), did(drill('nd'), 'A', 'not_delivered'), did(drill('wd'), 'B'),
        did(drill('wd2', { version: 2 }), 'B'), did(drill('rep'), 'A', 'unknown')) }) },
  { id: 'gym-two-live-rows', covers: 'two live gym drills on one version: the one that meets the cue rule, whatever their order; the newest version run; '
      + "the gym's cues for another version never decide the cue rule",
    input: base({ drills: [JAB, TWO2, drill('cv', { skill_id: CODE, version: 2 })],
      gymDrills: [runs(JAB, { drill_id: 'gym-a', cues: [] }), runs(JAB, { drill_id: 'gym-b' }), runs(TWO1), runs(TWO2),
        runs(drill('cv'), { cues: [] })] }) },
  { id: 'marks-step-no-level', covers: "a workout step with no level gives each of the drill's levels with its mark", input: base({ drills: [S5],
      templates: [template('t-s5', [step(1, S5)])] }) },
  { id: 'energy-harder-asked', covers: 'energy with a harder option asked: the question is not used, and the list says so',
    input: base({ target: { kind: 'energy' }, harderThan: { lineage: 'missing', version: 1, demandLevel: 'A' } }) },
  { id: 'workout-limits-every-step', covers: "a minor's cap: a step stored at a sparring level, a step on an unmatched drill at one, a step with no level on a "
      + 'drill whose C is one, and an older workout version with such a step beside its current one',
    input: base({ limits: { reading: minor(cap('light_technical', 2)), hardOpenDaysIn7: 0 }, drills: [JAB, UP, SPAR],
    templates: [template('t-stored', [step(1, JAB, 'A', 'controlled_sparring')]), template('t-unmatched', [step(1, JAB, 'A'), step(2, SPAR, 'A')]),
      template('t-up', [step(1, UP)]),
      template('t-old', [step(1, JAB, 'A', 'controlled_sparring')], { active: false, superseded_at: OLD }), template('t-old', [step(1, JAB, 'A')], { version: 2 })],
    earlierWork: read(didWorkout(template('t-old', []))) }) },
  { id: 'flags-universal-b-to-c', covers: "harder than level B, so C; the drill's and the workout's authorization flags; a universal stop rule",
    input: base({ harderThan: { lineage: 'au', version: 1, demandLevel: 'B' }, drills: [drill('au', { skill_id: CODE, requires_coach_authorization: true,
      universal_stop_rules: [{ universal_rule_id: 'ust_fake11', condition_text: 'made-up gym-wide stop rule', rule_kind: 'safety', origin: 'universal' }] })],
    templates: [template('t-au', [step(1, drill('au'), 'C')], { requires_coach_authorization: true })] }) },
  { id: 'drill-with-no-level', covers: 'a drill with no demand level: one option with no level, named, not dropped',
    input: base({ drills: [drill('nolvl', { skill_id: CODE, scale_levels: [] })] }) },
  { id: 'adult-heat-zero', covers: 'a heat number of 0 minutes is a number the coach set, not unreadable',
    input: base({ limits: { reading: adult({ heat_exposure_minutes_per_session: { ...HEAT, value_number: 0 } }), hardOpenDaysIn7: 0 } }) },
  { id: 'adult-heat-no-id', covers: 'a heat row with no limit id is not read, never shown as set',
    input: base({ limits: { reading: adult({ heat_exposure_minutes_per_session: { ...HEAT, limit_id: '' } }), hardOpenDaysIn7: 0 } }) },
  { id: 'easier-link-one-step', covers: "easier links followed one step only; one drill linked from two, with both reasons; one note for a withdrawn drill two link to",
    input: base({ drills: [JAB, SEC, EASY, OUT, GONE], easierLinks: [link('jab', 'easy'), link('sec', 'easy'), link('easy', 'out'), link('jab', 'gone'), link('sec', 'gone')] }) },
  { id: 'energy-earlier-workout', covers: 'energy, with no drill at all: a workout the athlete did is listed',
    input: base({ target: { kind: 'energy' }, drills: [], templates: [template('t-free', [step(1, null)])], earlierWork: read(didWorkout(template('t-free', []))) }) },
  // App Overwatch's ruling 2 (8233317809 on #3212): point 1, and the faults the reviewers planted.
  { id: 'done-in-a-workout-beside-planned', covers: "a drill done in a delivered workout and only planned on its own reads not known, with its own counts; "
      + 'one delivered on its own and in the workout stays recorded, with its own counts only',
    input: base({ drills: [JAB, SEC], templates: [template('t-w', [step(1, JAB, 'A'), step(2, SEC, 'A')])],
      earlierWork: read(didWorkout(template('t-w', [])), did(JAB, 'A', 'planned'), did(SEC, 'A')) }) },
  { id: 'done-in-a-workout-beside-not-delivered', covers: 'a drill done in a delivered workout and not delivered on its own reads not known, with its own counts',
    input: base({ drills: [JAB], templates: [template('t-w', [step(1, JAB, 'A')])],
      earlierWork: read(didWorkout(template('t-w', [])), did(JAB, 'A', 'not_delivered')) }) },
  { id: 'newer-version-past-limit', covers: "two older versions within a minor's cap, done; the current one passes it and is listed under its own heading",
    input: base({ limits: { reading: minor(cap('light_technical', 2)), hardOpenDaysIn7: 0 },
      drills: [drill('rp', { skill_id: null, superseded_at: OLD }), drill('rp', { skill_id: null, version: 2, superseded_at: OLD }),
        drill('rp', { skill_id: null, version: 3, scale_levels: levels({ B: 'controlled_sparring' }) })],
      earlierWork: read(did(drill('rp'), 'B'), did(drill('rp', { version: 2 }), 'B')) }) },
  { id: 'done-in-a-withdrawn-workout', covers: 'delivered work on a withdrawn workout still says its drill, which is current, was done in a workout',
    input: base({ drills: [JAB], templates: [template('t-gone', [step(1, JAB, 'A')], { active: false })],
      earlierWork: read(didWorkout(template('t-gone', []))) }) },
  { id: 'newer-version-unknown-work', covers: 'work not known to be delivered on an older version: the current version is beside it too',
    input: base({ drills: [UNC1, UNC2], earlierWork: read(did(UNC1, 'B', 'unknown')) }) },
  { id: 'step-no-level-missing-level', covers: "a step with no level on a drill without level C: marks for the drill's own levels only",
    input: base({ drills: [drill('ab', { skill_id: CODE, scale_levels: levels().slice(0, 2) })],
      templates: [template('t-ab', [step(1, drill('ab', { skill_id: CODE, scale_levels: levels().slice(0, 2) }))])] }) },
  { id: 'planned-and-not-delivered-apart', covers: 'a listed option with planned and undelivered work of its own: each counted apart',
    input: base({ earlierWork: read(did(JAB, 'A', 'planned'), did(JAB, 'A', 'not_delivered')) }) },
  // The Claude review of round 2 (8233637952 on #3212), E-01 and E-02; App Overwatch put them in #3213 (8233647263).
  { id: 'own-unknown-beside-workout', covers: "a drill's own work not known to be delivered, beside a delivered workout it is a step of: recorded, with that work",
    input: base({ drills: [JAB], templates: [template('t-w', [step(1, JAB, 'A')])],
      earlierWork: read(didWorkout(template('t-w', [])), did(JAB, 'A', 'unknown')) }) },
  { id: 'harder-older-lacks-next-level', covers: 'harder than an older version without the next level: the note names that version; the current one, '
      + 'which has it, is listed beside it',
    input: base({ harderThan: { lineage: 'c', version: 1, demandLevel: 'B' },
      drills: [drill('c', { skill_id: CODE, superseded_at: OLD, scale_levels: levels().slice(0, 2) }), drill('c', { skill_id: CODE, version: 2 })] }) },
  // 14b-3 (8299224777 on #3005): a hidden drill is said as hidden, never as having no current version.
  { id: 'hidden-drill-not-run', covers: 'a hidden drill an easier link names and the athlete did, which the gym does not run: not listed, each said as '
      + 'hidden; and a withdrawn drill they did, said as having no current version',
    input: base({ drills: [JAB, HIDDEN, GONE], easierLinks: [link('jab', HIDDEN.lineage_id)], earlierWork: read(did(HIDDEN, 'A'), did(GONE, 'A')) }) },
  { id: 'hidden-drill-still-run', covers: 'harder than a hidden drill the gym still runs, which the athlete did at the next level: the next level is '
      + 'said as hidden, and that work lists it, marked hidden',
    input: base({ drills: [JAB, HIDDEN], harderThan: { lineage: HIDDEN.lineage_id, version: 1, demandLevel: 'A' }, earlierWork: read(did(HIDDEN, 'B')),
      gymDrills: [runs(HIDDEN)] }) },
  { id: 'throws-duplicate-demand-level', covers: 'one demand level twice on a drill',
    input: base({ drills: [drill('jab', { skill_id: CODE, scale_levels: [...levels(), { scale_level: 'C', contact_level: 'none', authoring_state: 'authored' }] })] }) },
  { id: 'throws-uncoded-negative', covers: 'the uncoded count is below zero', input: base({ uncodedDrills: -1 }) },
  { id: 'throws-harder-level', covers: 'a harder option asked at a level that is not A, B or C',
    input: base({ harderThan: { lineage: 'jab', version: 1, demandLevel: 'D' as ScaleLevel } }) },
  { id: 'throws-duplicate-drill', covers: 'one drill version twice', input: base({ drills: [JAB, JAB] }) },
  { id: 'throws-duplicate-template', covers: 'one workout version twice',
    input: base({ templates: [template('t-jab', [step(1, JAB, 'A')]), template('t-jab', [step(1, JAB, 'A')])] }) },
  { id: 'throws-step-drill', covers: "a listed workout's step names a drill not supplied",
    input: base({ templates: [template('t-jab', [{ ...step(1, JAB, 'A'), drill_id: 'lib-missing' }])] }) },
  // C-11 (ruling 8231072103 on #3212): a version the gym no longer holds is counted, whatever its delivery, and the list
  // is still given. Before, this was the throw earlier_work_not_supplied.
  // Detail 3 of 8247889925 on #3005: a level the held version no longer has is counted the same way, and leaves the
  // version's other levels as they would be without it.
  // Ruling 8248973620, point 2: the workout version gone was delivered, so its steps cannot be read, and the level with
  // no work of its own is not known.
  { id: 'earlier-work-no-longer-held', covers: 'earlier work names a drill version and a workout version not supplied, one delivered, '
      + 'one planned and one not delivered, and a level a drill version supplied no longer has: counted in one note, never listed; the '
      + 'work on a version and level held is still listed, and the other level is not known, since the workout gone may have been it',
    input: base({ drills: [JAB_AB], earlierWork: read(did(OUT, 'A'), did(OUT, 'B', 'planned'), did(OUT, 'C', 'not_delivered'),
      didWorkout(template('t-gone', [step(1, JAB, 'A')])), did(JAB_AB, 'C'), did(JAB_AB, 'B')) }) },
  { id: 'earlier-work-workout-gone-delivered', covers: 'only a delivered workout version not supplied: in the note, and every drill option '
      + 'with no work of its own is not known, since its steps cannot be read',
    input: base({ drills: [JAB], earlierWork: read(didWorkout(template('t-gone', []))) }) },
  { id: 'earlier-work-workout-gone-and-no-option', covers: 'a delivered workout version not supplied and a row naming no option: '
      + 'the workout gone is the reason given',
    input: base({ drills: [JAB], earlierWork: read(did(null, null), didWorkout(template('t-gone', []))) }) },
  { id: 'earlier-work-workout-gone-unknown', covers: 'only unknown work on a workout version not supplied: as delivered, the drill options '
      + 'with no work of their own are not known',
    input: base({ drills: [JAB], earlierWork: read(didWorkout(template('t-gone', []), 'unknown')) }) },
  { id: 'earlier-work-workout-gone-planned', covers: 'only planned work on a workout version not supplied: in the note, and not tried yet is true',
    input: base({ drills: [JAB], earlierWork: read(didWorkout(template('t-gone', []), 'planned')) }) },
  { id: 'earlier-work-workout-gone-current-lineage', covers: 'delivered work on a workout version not supplied whose lineage has a '
      + 'current version: the drills are not known, and the current workout, a workout option, is not tried yet',
    input: base({ drills: [JAB], templates: [TG2], earlierWork: read(didWorkout(TG1)) }) },
  { id: 'earlier-work-workout-gone-beside-current', covers: 'a delivered workout version not supplied, beside another current workout '
      + 'with a step on the drill: the drills are not known, and that workout is not tried yet',
    input: base({ drills: [JAB], templates: [T_JAB], earlierWork: read(didWorkout(template('t-gone', []))) }) },
  { id: 'earlier-work-drill-gone', covers: 'only delivered work on a drill version not supplied: in the note, and another drill is not tried yet',
    input: base({ drills: [JAB], earlierWork: read(did(OUT, 'A')) }) },
  // Ruling 8250883776, point 1: a step typed in words may have been the drill. No words are matched to names.
  { id: 'earlier-work-step-in-words', covers: 'a delivered workout with a step typed in words, beside a current workout with a step on '
      + 'the drill: the drills with no other answer are not known, the work is counted in a note, and the current workout is not tried yet',
    input: base({ drills: [JAB], templates: [T_TYPED, T_JAB], earlierWork: read(didWorkout(T_TYPED)) }) },
  { id: 'earlier-work-step-in-words-unknown', covers: 'unknown work on a workout with a step typed in words: the same',
    input: base({ drills: [JAB], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED, 'unknown')) }) },
  { id: 'earlier-work-step-in-words-not-delivered', covers: 'a workout with a step typed in words, not delivered: no step-in-words note '
      + '(the planned-or-not-delivered one stays), and not tried yet',
    input: base({ drills: [JAB], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED, 'not_delivered')) }) },
  { id: 'earlier-work-step-in-words-is-last', covers: 'a step typed in words beside own work only not delivered and a level not named: '
      + 'each of those answers first, and the rest are not known for the typed step',
    input: base({ drills: [JAB, SEC], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED), did(JAB, 'A', 'not_delivered'),
      did(SEC, null)) }) },
  { id: 'earlier-work-step-in-words-after-workout-gone', covers: 'a step typed in words beside a delivered workout gone: the workout gone answers',
    input: base({ drills: [JAB], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED), didWorkout(template('t-gone', []))) }) },
  { id: 'earlier-work-step-in-words-after-no-option', covers: 'a step typed in words beside a row naming no option: the row answers',
    input: base({ drills: [JAB], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED), did(null, null)) }) },
  // 8251402384: the typed steps answer last on a workout withdrawn since and beside a level gone, and work is counted, not steps.
  { id: 'earlier-work-step-in-words-withdrawn-workout', covers: 'a workout withdrawn since, with a step on the drill at A and two steps '
      + 'typed in words, delivered twice: A was done in a workout, the other levels are not known for the typed steps, and the note counts 2',
    input: base({ drills: [JAB], templates: [T_GONE_TYPED], earlierWork: read(didWorkout(T_GONE_TYPED), didWorkout(T_GONE_TYPED)) }) },
  { id: 'earlier-work-step-in-words-after-gone-level', covers: 'a step typed in words beside work at a level gone: the gone level answers, '
      + 'with its counts',
    input: base({ drills: [JAB_NONE], templates: [T_TYPED], earlierWork: read(didWorkout(T_TYPED), did(JAB_NONE, 'B')) }) },
  { id: 'earlier-work-workout-gone-after-level-not-named', covers: "a delivered workout gone beside work naming no level of one drill: "
      + "that drill's levels are not known for the level, another drill's for the workout gone",
    input: base({ drills: [JAB, SEC], earlierWork: read(didWorkout(template('t-gone', [])), did(SEC, null)) }) },
  { id: 'earlier-work-own-not-done-before-level-not-named', covers: "a drill's own work at A only not delivered, and work naming no level "
      + 'of it: A is recorded, the other levels are not known',
    input: base({ drills: [JAB], earlierWork: read(did(JAB, null), did(JAB, 'A', 'not_delivered')) }) },
  { id: 'earlier-work-workout-gone-not-delivered', covers: 'only a workout version not supplied, not delivered: in the note, and nothing done, '
      + 'so the drill options are not tried yet',
    input: base({ drills: [JAB], earlierWork: read(didWorkout(template('t-gone', []), 'not_delivered')) }) },
  // Ruling 8248973620, point 1 (R-01): the no-level option of a drill with no level left counts a step at any level.
  { id: 'earlier-work-no-level-drill-in-a-workout', covers: 'a drill with no level, done as a workout step at a level: the workout is '
      + 'recorded, and the drill is done in a workout, never not tried yet',
    input: base({ drills: [JAB_NONE], templates: [T_NONE], earlierWork: read(didWorkout(T_NONE)) }) },
  // Ruling 8248499609: a held version with no level left was done, so its own option never says "not tried yet".
  { id: 'earlier-work-every-level-gone', covers: 'work on a held drill version that has no level left, one piece delivered and one not delivered: '
      + 'counted in the note, and the version\'s own option says it was done before at a level it no longer has, each piece with its state',
    input: base({ drills: [JAB_NONE], earlierWork: read(did(JAB_NONE, 'B'), did(JAB_NONE, 'C', 'not_delivered')) }) },
  // Ruling 8248973620, point 3: own work done, then work done at a level gone, then done in a workout, then the rest.
  { id: 'earlier-work-gone-level-unknown', covers: 'unknown work at a level gone: as delivered, the gone level answers, with its counts',
    input: base({ drills: [JAB_NONE], earlierWork: read(did(JAB_NONE, 'B', 'unknown')) }) },
  { id: 'earlier-work-no-level-drill-step-no-level', covers: 'a drill with no level, done as a workout step with no level: done in a workout',
    input: base({ drills: [JAB_NONE], templates: [T_NONE_ANY], earlierWork: read(didWorkout(T_NONE_ANY)) }) },
  { id: 'earlier-work-order-gone-level-then-workout', covers: 'work at a level gone, then a workout with a step on the drill: '
      + 'the gone level answers first, with its counts',
    input: base({ drills: [JAB_NONE], templates: [T_NONE], earlierWork: read(did(JAB_NONE, 'B'), didWorkout(T_NONE)) }) },
  { id: 'earlier-work-order-workout-then-gone-level', covers: 'the same work in the other order: the same answer',
    input: base({ drills: [JAB_NONE], templates: [T_NONE], earlierWork: read(didWorkout(T_NONE), did(JAB_NONE, 'B')) }) },
  { id: 'earlier-work-order-own-then-gone-level', covers: "the version's own work done, at no level, and work at a level gone: recorded, as own work",
    input: base({ drills: [JAB_NONE], earlierWork: read(did(JAB_NONE, 'B'), did(JAB_NONE, null)) }) },
  { id: 'earlier-work-gone-level-not-delivered-in-a-workout', covers: 'work at a level gone only not delivered, and the workout done: '
      + 'that work is in the note only, and the workout answers',
    input: base({ drills: [JAB_NONE], templates: [T_NONE], earlierWork: read(did(JAB_NONE, 'B', 'not_delivered'), didWorkout(T_NONE)) }) },
  { id: 'earlier-work-gone-level-not-delivered', covers: 'work at a level gone, only not delivered: in the note, and not tried yet is true',
    input: base({ drills: [JAB_NONE], earlierWork: read(did(JAB_NONE, 'B', 'not_delivered')) }) },
  { id: 'earlier-work-gone-level-and-no-option', covers: 'work at a level gone, and a row naming no option: the gone level answers',
    input: base({ drills: [JAB_NONE], earlierWork: read(did(null, null), did(JAB_NONE, 'B')) }) },
  { id: 'earlier-work-gone-level-other-version', covers: 'work at a level gone on an older version with no level left: the current '
      + 'version, which has none either, is not tried yet',
    input: base({ drills: [JAB_NONE1, JAB_NONE2], earlierWork: read(did(JAB_NONE1, 'B')) }) },
  { id: 'throws-delivery', covers: 'earlier work with a delivery state that is not one',
    input: base({ earlierWork: read({ ...did(JAB, 'A'), delivery: 'done' as 'delivered' }) }) },
  { id: 'throws-linked-drill', covers: 'a live easier link names a lineage with no version supplied', input: base({ easierLinks: [link('jab', 'missing')] }) },
  { id: 'throws-uncoded-count', covers: 'the uncoded count is not a whole number', input: base({ uncodedDrills: Number.NaN }) },
  { id: 'throws-step-lineage', covers: "a step's drill is of another lineage than the step says",
    input: base({ templates: [template('t-jab', [{ ...step(1, JAB, 'A'), drill_lineage_id: 'jab' }, { ...step(2, JAB, 'A'), drill_lineage_id: 'other' }])] }) },
  { id: 'throws-harder-than', covers: 'a harder option for a drill not supplied',
    input: base({ harderThan: { lineage: 'missing', version: 1, demandLevel: 'A' } }) },
];

const THROWS = ['duplicate_drill_version', 'duplicate_demand_level', 'duplicate_template_version', 'step_drill_not_supplied',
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
      .toEqual(['earlier_work', 'easier_link', 'harder_link', 'newer_version', 'next_demand_level', 'skill_code', 'workout_step']);
    expect(uniq(options.flatMap((o) => o.reasons.filter((r: Out) => r.via === 'skill_code').map((r: Out) => r.code)))).toEqual(['primary', 'secondary']);
    expect(uniq(facts.map((f) => f.hidden))).toEqual([false, true]);
    expect(uniq(facts.map((f) => f.gym))).toEqual(['cannot_be_picked', 'not_in_gym_drills_yet', 'retired_by_gym', 'runs_another_version', 'runs_this_version']);
    expect(uniq(listed.flatMap((c) => c.expected.notes.map((n: Out) => n.note)))).toEqual(['earlier_work_cannot_be_identified', 'earlier_work_hidden_drill', 'earlier_work_names_no_option',
      'earlier_work_no_current_version', 'earlier_work_not_read_yet', 'earlier_work_option_no_longer_held', 'earlier_work_planned_or_not_delivered', 'earlier_work_step_in_words', 'energy_has_no_skill_code',
      'harder_option_not_used_for_energy', 'linked_drill_has_no_current_version', 'linked_drill_hidden', 'newer_version_level_not_on_drill', 'next_demand_level_hidden', 'next_demand_level_not_on_drill',
      'no_demand_level_above', 'uncoded_drills']);
    expect(uniq(options.map((o) => `${o.earlier.state}:${o.earlier.why ?? ''}`))).toEqual(['not_known:done_at_a_level_no_longer_held', 'not_known:done_in_a_workout', 'not_known:not_read_yet',
      'not_known:some_work_has_a_step_in_words', 'not_known:some_work_names_a_workout_no_longer_held', 'not_known:some_work_names_no_level',
      'not_known:some_work_names_no_option', 'not_tried_yet:', 'recorded:']);
    expect(uniq(options.map((o) => o.limits.status))).toEqual(['clear', 'confirm_first', 'not_ordered', 'past_limit']);
    expect(uniq(facts.flatMap((f) => [f.skillCode.primaryMark, ...f.levelMarks.map((m: Out) => m.mark)]))).toEqual(['draft', 'not_checked', 'not_draft']);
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

  it("each option's counts are exactly the work that names it: none moves to a newer version, and none is lost before it is listed", () => {
    for (const { id, input, expected } of listed) {
      const work = input.earlierWork;
      if (work.state !== 'read') continue;
      for (const o of all(expected)) {
        const named = work.executions.filter((e) => e.option !== null && gatherOptionKey(e.option) === o.key);
        const counts = Object.fromEntries(DELIVERIES.map((d) => [d, named.filter((e) => e.delivery === d).length]));
        // Done in a workout keeps the option's own counts, none of them delivered or unknown (ruling 2, point 1).
        if (o.earlier.why === 'done_in_a_workout') {
          expect([id, o.key, o.earlier, counts.delivered + counts.unknown]).toEqual([id, o.key, { state: 'not_known', why: 'done_in_a_workout', ...counts }, 0]);
        } else if (o.earlier.why === 'done_at_a_level_no_longer_held') {
          // Its counts are the work on its version at a level, which that version (with none left) does not have.
          const gone = work.executions.filter((e) => e.option?.kind === 'drill' && e.option.lineage === o.identity.lineage
            && e.option.version === o.identity.version && e.option.demandLevel !== null);
          const goneCounts = Object.fromEntries(DELIVERIES.map((d) => [d, gone.filter((e) => e.delivery === d).length]));
          expect([id, o.key, o.identity.demandLevel, named.length, goneCounts.delivered + goneCounts.unknown > 0, o.earlier])
            .toEqual([id, o.key, null, 0, true, { state: 'not_known', why: 'done_at_a_level_no_longer_held', ...goneCounts }]);
        } else {
          expect([id, o.key, o.earlier]).toEqual([id, o.key, named.length > 0 ? { state: 'recorded', ...counts } : expect.not.objectContaining({ state: 'recorded' })]);
        }
      }
    }
  });

  it('"not tried yet" is said only when nothing the athlete did on this target could be the option (ruling 8248973620)', () => {
    for (const { id, input, expected } of listed) {
      const work = input.earlierWork;
      const done = work.state === 'read' ? work.executions.filter((e) => e.delivery === 'delivered' || e.delivery === 'unknown') : [];
      const templateOf = (o: OptionIdentity) => input.templates.find((t) => t.lineage_id === o.lineage && t.version === o.version);
      // Read, and every row names an option. For a drill only (R3221-06): no workout done whose steps cannot be read,
      // and none with a step typed in words, which may have been it.
      const fullyRead = work.state === 'read' && work.executions.every((e) => e.option !== null);
      const doneWorkouts = done.filter((e) => e.option?.kind === 'workout').map((e) => templateOf(e.option as OptionIdentity));
      const drillsKnown = doneWorkouts.every((t) => t !== undefined && t.items.every((item) => item.drill_lineage_id !== null));
      const either = (a: ScaleLevel | null, b: ScaleLevel | null) => a === null || b === null || a === b;
      for (const o of all(expected).filter((option) => option.earlier.state === 'not_tried_yet')) {
        const { kind, lineage, version, demandLevel } = o.identity as OptionIdentity;
        // Nothing done on its version at its level, at none, or (for an option with no level) at any.
        const onIt = done.some((e) => e.option?.kind === kind && e.option.lineage === lineage && e.option.version === version
          && either(e.option.demandLevel, demandLevel));
        // Nothing done in a workout with a step on it at its level, at none, or at any.
        const inAWorkout = kind === 'drill' && done.some((e) => e.option?.kind === 'workout'
          && (templateOf(e.option)?.items ?? []).some((item) => item.drill_lineage_id === lineage && either(item.scale_level, demandLevel)));
        expect([id, o.key, fullyRead, kind === 'workout' || drillsKnown, onIt, inAWorkout]).toEqual([id, o.key, true, true, false, false]);
      }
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
