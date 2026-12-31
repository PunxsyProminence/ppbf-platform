/**
 * Golden vectors for the limits of the improvement options (docs/current/SHADOW_IMPROVE_DESIGN.md section 6;
 * slice 1 of section 10): checkImprovementLimits and optionContactLevel (improvementLimits.ts), with
 * limitsStopReason (shadowCoachRecommendation.ts) behind them.
 *
 * The simulation (slice 3) copies them in Python and must match these before any run (section 8;
 * research/sim/README.md). This suite writes the TypeScript answers for a fixed set of made-up inputs to
 * research/sim/golden/improvement_limits.json and fails when the file no longer matches. Same pattern as
 * gapOutcomeGolden.test.ts.
 *
 * NO POLICY LIVES HERE. Every limit, id and day below is made up to reach a branch or an edge.
 *
 * Regenerate after a deliberate change to one of those files:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementLimitsGolden
 * and commit the file with the change.
 */

import fs from 'node:fs';
import path from 'node:path';

import { CONTACT_STAGES, type ContactStage } from './athleteContactCaps';
import { MINOR_LIMIT_TYPES } from './athleteMinorLimits';
import {
  checkImprovementLimits,
  type FitConfirmation,
  type ImprovementLimitsInput,
  type ImprovementOption,
  LIMIT_NAMES,
  optionContactLevel,
  SCALE_LEVELS,
  type WorkoutItemContact,
} from './improvementLimits';
import { GATED_CONTACT_LEVELS } from './medicalRestrictions';
import type { ShadowAthleteLimits } from './shadowContextBuilder';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_limits.json');

type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase { readonly id: string; readonly fn: string; readonly covers: string; readonly input: Out }

// ── made-up limits ──
const SET_AT = '2026-12-01T15:00:00.000Z';
type MinorLimits = Exclude<ShadowAthleteLimits['minorLimits'], 'unavailable'>;
type Cap = NonNullable<Exclude<ShadowAthleteLimits['contactCap'], 'unavailable'>>;
const HEAT = { limit_id: 'fake-heat-2', value_number: 20, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const CUT = { limit_id: 'fake-cut-2', value_number: 3, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const SUPERVISION = { limit_id: 'fake-sup-2', value_number: null, value_text: 'made-up supervision words', set_at: SET_AT, set_by_role: 'coach' as const };
const NO_LIMITS: MinorLimits['limits'] = { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null };
const ALL_LIMITS: MinorLimits['limits'] = { heat_exposure_minutes_per_session: HEAT, weight_cut_max_percent_body_weight: CUT, supervision: SUPERVISION };
const cap = (highest: string | null, most: unknown): Cap => ({
  cap_id: 'fake-cap-2', highest_allowed_stage: highest as ContactStage | null, max_hard_open_sessions_per_7_days: most as number | null,
  set_at: SET_AT, set_by_role: 'coach' });
const reading = (minor: boolean | 'unavailable', limits: Partial<MinorLimits['limits']>, contactCap: ShadowAthleteLimits['contactCap']): ShadowAthleteLimits => ({
  athleteId: 'fake-athlete',
  minorLimits: minor === 'unavailable' ? 'unavailable' : { athleteIsMinor: minor, limits: { ...NO_LIMITS, ...limits } },
  contactCap,
});
const minor = (contactCap: ShadowAthleteLimits['contactCap'] = cap('open_sparring', 2), limits: Partial<MinorLimits['limits']> = {}) =>
  reading(true, { ...ALL_LIMITS, ...limits }, contactCap);
const adult = (contactCap: ShadowAthleteLimits['contactCap'] = null, limits: Partial<MinorLimits['limits']> = {}) => reading(false, limits, contactCap);

// ── made-up options ──
const drill = (key: string, drillLevel: string | null, scaleLevel: string | null = 'A', demandLevels: Out = { A: drillLevel }): ImprovementOption =>
  ({ key, kind: 'drill', drillLevel, scaleLevel, demandLevels } as ImprovementOption);
const item = (over: Partial<Record<keyof WorkoutItemContact, unknown>> = {}): WorkoutItemContact =>
  ({ storedLevel: 'none', freeText: false, drillLevel: 'none', scaleLevel: 'A', demandLevels: { A: 'none' }, ...over } as WorkoutItemContact);
const workout = (key: string, items: WorkoutItemContact[]): ImprovementOption => ({ key, kind: 'workout', items });
const NUTRITION: ImprovementOption = { key: 'fake-nutrition', kind: 'nutrition' };
/** One drill at each rung, and nutrition. */
const LADDER: ImprovementOption[] = [...CONTACT_STAGES.map((stage) => drill(`fake-drill-${stage}`, stage)), NUTRITION];
const SPARRING: ImprovementOption[] = [drill('fake-drill-light_technical', 'light_technical'), drill('fake-drill-controlled_sparring', 'controlled_sparring'), drill('fake-drill-open_sparring', 'open_sparring')];
const UNKNOWN: ImprovementOption[] = [workout('fake-workout-free-text', [item(), item({ freeText: true, drillLevel: null, demandLevels: {} })]), drill('fake-drill-unknown', null)];
const fits = (keys: readonly string[], limitIds: readonly [string, string] = [HEAT.limit_id, SUPERVISION.limit_id]): FitConfirmation[] => keys.flatMap((optionKey) => [
  { optionKey, limitType: 'heat_exposure_minutes_per_session' as const, limitId: limitIds[0], answer: 'fits' as const },
  { optionKey, limitType: 'supervision' as const, limitId: limitIds[1], answer: 'fits' as const }]);
const confirmAll = (options: readonly ImprovementOption[]) => fits(options.map((o) => o.key));

const limits = (id: string, covers: string, read: ShadowAthleteLimits | null, options: readonly ImprovementOption[] = LADDER,
  over: Partial<Pick<ImprovementLimitsInput, 'hardOpenDaysIn7' | 'confirmations'>> = {}): GoldenCase => ({
  id, fn: 'checkImprovementLimits', covers,
  input: { reading: read, hardOpenDaysIn7: 0, options, confirmations: confirmAll(options), ...over },
});
const level = (id: string, covers: string, option: ImprovementOption): GoldenCase => ({ id, fn: 'optionContactLevel', covers, input: { option } });
const heatSet = adult(null, { heat_exposure_minutes_per_session: HEAT, supervision: SUPERVISION });
/** The same reading with one key left out (not set to null): what the case is about. */
const leaveOut = <T extends object>(record: T, key: string): T => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key)) as T;
const withRows = (read: ShadowAthleteLimits, rows: unknown): ShadowAthleteLimits =>
  ({ ...read, minorLimits: { ...(read.minorLimits as MinorLimits), limits: rows as MinorLimits['limits'] } });
const ONE = [drill('fake-drill-a', 'light_technical'), NUTRITION];
/** Every character JavaScript's trim removes (ECMAScript WhiteSpace and LineTerminator). */
const JS_WHITESPACE = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const keyed = (key: unknown, base: ImprovementOption): ImprovementOption => ({ ...base, key } as unknown as ImprovementOption);
/** An adult's list whose options are not a list (limits() would call map on them to build the confirmations). */
const notAList = (id: string, covers: string, options: unknown): GoldenCase =>
  ({ id, fn: 'checkImprovementLimits', covers, input: { reading: adult(), hardOpenDaysIn7: 0, options, confirmations: [] } });

const CASES: readonly GoldenCase[] = [
  // ── the list stops (limitsStopReason, then the check beside it) ──
  limits('refused', 'a refused read says nothing about limits', null),
  limits('minor-limits-unread', 'the minor limits could not be read, so neither is the age', reading('unavailable', {}, null)),
  limits('both-unread', 'neither part could be read', reading('unavailable', {}, 'unavailable')),
  limits('minor-cap-unread', 'a minor whose contact cap could not be read', minor('unavailable')),
  ...MINOR_LIMIT_TYPES.map((type) => limits(`minor-missing-${type}`, 'a minor with one coach-set limit not set', minor(undefined, { [type]: null }))),
  limits('minor-no-cap', 'a minor with no contact cap ever set', minor(null)),
  limits('minor-cap-no-stage', 'a minor whose cap holds only a 7-day number', minor(cap(null, 2))),
  limits('minor-nothing-set', 'a minor with nothing set names all four', reading(true, {}, null)),
  limits('minor-missing-and-cap-unread', 'a minor with a limit missing and the cap unreadable', minor('unavailable', { supervision: null })),
  limits('minor-stage-off-ladder', 'a minor whose stage is not a rung of the ladder', minor(cap('full_contact', 2))),
  limits('minor-7-day-not-whole', 'a minor whose 7-day number is not a whole number', minor(cap('open_sparring', 1.5))),
  limits('minor-7-day-negative', 'a minor whose 7-day number is below 0', minor(cap('open_sparring', -1))),
  limits('minor-heat-not-number', 'a minor whose heat limit holds no number', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: null } })),
  limits('minor-heat-negative', 'a minor whose heat limit is below 0', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: -5 } })),
  limits('minor-cut-text', 'a minor whose weight-cut number is text', minor(undefined, { weight_cut_max_percent_body_weight: { ...CUT, value_number: '3' as unknown as number } })),
  limits('minor-supervision-blank', 'a minor whose supervision words are blank', minor(undefined, { supervision: { ...SUPERVISION, value_text: '  ' } })),
  limits('minor-missing-and-malformed', 'a minor with a limit missing and a stage off the ladder', minor(cap('full_contact', 2), { heat_exposure_minutes_per_session: null })),
  limits('minor-heat-zero', 'a heat limit of 0 minutes is a limit', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: 0 } })),
  limits('minor-heat-true', 'a minor whose heat number is true: true is not a number', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: true as unknown as number } })),
  limits('minor-7-day-true', 'a minor whose 7-day number is true', minor(cap('open_sparring', true))),
  limits('minor-supervision-null', 'a supervision row with no words', minor(undefined, { supervision: { ...SUPERVISION, value_text: null as unknown as string } })),
  limits('minor-supervision-bom', 'words that are only U+FEFF are blank: JavaScript trim removes it', minor(undefined, { supervision: { ...SUPERVISION, value_text: '\ufeff' } })),
  limits('minor-supervision-x1c', 'words that are only U+001C are not blank: JavaScript trim keeps it', minor(undefined, { supervision: { ...SUPERVISION, value_text: '\x1c' } }), ONE),
  limits('minor-supervision-nel', 'words that are only U+0085 are not blank: JavaScript trim keeps it, Python strip does not', minor(undefined, { supervision: { ...SUPERVISION, value_text: '\u0085' } }), ONE),
  limits('minor-heat-nan', 'a minor whose heat number is NaN: not a number to read', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: NaN } })),
  limits('minor-heat-infinity', 'a minor whose heat number is Infinity: not finite, though above 0', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: Infinity } })),
  limits('minor-cut-minus-infinity', 'a minor whose weight-cut number is -Infinity', minor(undefined, { weight_cut_max_percent_body_weight: { ...CUT, value_number: -Infinity } })),
  limits('minor-heat-minus-zero', 'a heat number of minus zero is 0, a limit', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, value_number: -0 } }), ONE),
  limits('minor-7-day-nan', 'a minor whose 7-day number is NaN', minor(cap('open_sparring', NaN))),
  limits('minor-row-id-empty', 'a minor whose heat row id is empty text', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, limit_id: '' } })),
  limits('minor-row-id-bom', 'an id that is only U+FEFF is an id: ids are not trimmed, and a confirmation matches it', minor(undefined, {
    heat_exposure_minutes_per_session: { ...HEAT, limit_id: '\ufeff' } }), ONE, { confirmations: fits(['fake-drill-a'], ['\ufeff', SUPERVISION.limit_id]) }),
  limits('age-null', 'an age that is neither true nor false: nobody\'s age is known', reading(null as unknown as boolean, ALL_LIMITS, cap('open_sparring', 2))),
  limits('age-text', 'an age given as text, with nothing set', reading('yes' as unknown as boolean, {}, null)),
  limits('minor-row-left-out', 'a minor whose supervision row is left out of the reading (key absent): unreadable, not "not set"',
    withRows(minor(), leaveOut(ALL_LIMITS, 'supervision'))),
  limits('minor-row-no-id', 'a minor whose heat row has no id (key absent) to match a confirmation to',
    minor(undefined, { heat_exposure_minutes_per_session: leaveOut(HEAT, 'limit_id') as typeof HEAT })),
  limits('minor-no-row-record', 'a minor whose limit rows are left out entirely (key absent)', withRows(minor(), undefined)),
  limits('minor-row-id-null', 'a minor whose heat row id is null', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, limit_id: null as unknown as string } })),
  limits('minor-row-record-null', 'a minor whose limit rows are null', withRows(minor(), null)),
  limits('adult-no-row-record', 'an adult whose limit rows are left out entirely (key absent): read as limits that failed', withRows(adult(), undefined)),
  limits('adult-row-record-list', 'an adult whose limit rows are a list: a list is an object, so the list stands and each row is unreadable', withRows(adult(), []), ONE),

  // ── adults ──
  limits('adult-nothing-set', 'an adult with nothing set: nothing stops an option', adult()),
  limits('adult-cleared-cap', 'an adult whose cap was cleared reads as none set', adult(null), LADDER, { hardOpenDaysIn7: 9 }),
  limits('adult-cap-unread', 'an adult whose cap could not be read: what it may touch is not ordered', adult('unavailable')),
  limits('adult-cap-unread-unknown', 'the same, with levels that are not known', adult('unavailable'), UNKNOWN),
  limits('adult-stage-off-ladder', 'an adult whose stage is not a rung', adult(cap('full_contact', null))),
  limits('adult-7-day-not-whole', 'an adult whose 7-day number is not whole', adult(cap('open_sparring', 2.5))),
  limits('adult-7-day-infinity', 'an adult whose 7-day number is Infinity: not a whole number', adult(cap('open_sparring', Infinity)), SPARRING),
  limits('adult-heat-infinity', 'an adult whose heat number is Infinity', adult(null, { heat_exposure_minutes_per_session: { ...HEAT, value_number: Infinity } }), ONE),
  limits('adult-heat-not-number', 'an adult whose heat limit holds no number', adult(null, { heat_exposure_minutes_per_session: { ...HEAT, value_number: null } })),
  limits('adult-cut-not-number', 'an adult whose weight-cut number cannot be read: no option is a weight cut', adult(null, { weight_cut_max_percent_body_weight: { ...CUT, value_number: null } })),
  limits('adult-supervision-blank', 'an adult whose supervision words are blank', adult(null, { supervision: { ...SUPERVISION, value_text: '' } })),
  limits('adult-row-left-out', 'an adult whose heat row is left out (key absent): what it may touch is not ordered', withRows(adult(), leaveOut(NO_LIMITS, 'heat_exposure_minutes_per_session'))),
  limits('adult-unknown-levels', 'levels not known, with nothing set: only the free-text step is held back', adult(), UNKNOWN),
  limits('adult-unknown-heat-set', 'levels not known, with no contact limit set: the coach confirms heat and supervision', heatSet, UNKNOWN, { confirmations: [] }),
  limits('adult-unknown-stage-set', 'levels not known beside a stage', adult(cap('open_sparring', null)), UNKNOWN),
  limits('adult-days-true', 'a count of true is not a count', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: true as unknown as number }),
  limits('free-text-readable', 'a free-text step whose stored level reads none is still not trusted', adult(cap('open_sparring', null)), [workout('fake-workout-ft', [item(), item({ freeText: true })])]),
  limits('free-text-not-boolean', 'a step whose free-text mark is neither true nor false is held back as one, with nothing set', adult(),
    [workout('fake-workout-ftn', [item({ freeText: null })])]),

  // ── contact stage ──
  ...CONTACT_STAGES.map((stage) => limits(`stage-cap-${stage}`, 'each rung as the highest allowed stage', adult(cap(stage, null)))),
  limits('minor-stage-cap', 'a minor, every limit set and confirmed', minor(cap('conditioned', 2))),
  limits('minor-unconfirmed', 'a minor, nothing confirmed yet', minor(cap('conditioned', 2)), LADDER, { confirmations: [] }),
  limits('stage-demand-above', 'the demand level above the drill takes it past', adult(cap('light_technical', null)),
    [drill('fake-drill-b', 'none', 'B', { A: 'none', B: 'conditioned' }), drill('fake-drill-c', 'light_technical', 'B', { A: 'none', B: 'none' })]),
  limits('stage-no-scale', 'no demand level chosen: the highest the drill has', adult(cap('conditioned', null)),
    [drill('fake-drill-d', 'light_technical', null, { A: 'light_technical', B: 'conditioned', C: 'controlled_sparring' }), drill('fake-drill-e', 'light_technical', null, {})]),
  limits('stage-workout', 'a workout at the highest of its steps', adult(cap('conditioned', null)), [
    workout('fake-workout-a', [item({ storedLevel: 'light_technical' }), item({ drillLevel: 'conditioned', scaleLevel: 'B', demandLevels: { B: 'light_technical' } })]),
    workout('fake-workout-b', [item(), item({ storedLevel: 'controlled_sparring' })]),
    workout('fake-workout-c', [item({ scaleLevel: null, demandLevels: { A: 'none', C: 'open_sparring' } })]),
  ]),

  // ── the 7-day number ──
  limits('minor-no-7-day', 'a minor with no 7-day number: sparring-level options are not ordered', minor(cap('open_sparring', null))),
  limits('minor-no-7-day-unknown', 'the same, with levels that are not known', minor(cap('open_sparring', null)), UNKNOWN),
  limits('minor-no-7-day-below', 'a minor with no 7-day number and no sparring-level option: nothing asked', minor(cap('open_sparring', null)), LADDER.slice(0, 3)),
  limits('adult-no-7-day', 'an adult with no 7-day number', adult(cap('open_sparring', null))),
  ...[0, 1, 2, 3].map((days) => limits(`seven-day-${days}-of-2`, 'the 7-day edge: one more day past the most', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: days })),
  limits('seven-day-0-of-0', 'a most of 0: any sparring-level option passes it', adult(cap('open_sparring', 0)), SPARRING, { hardOpenDaysIn7: 0 }),
  limits('seven-day-count-failed', 'the days could not be counted', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: 'unavailable' }),
  limits('seven-day-count-not-read', 'the days were not read', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: null }),
  limits('seven-day-count-negative', 'a count below 0 is not a count', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: -1 }),
  limits('seven-day-count-nan', 'a count of NaN is not a count', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: NaN }),
  limits('seven-day-count-infinity', 'a count of Infinity is not a count', adult(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: Infinity }),
  limits('seven-day-count-minus-zero', 'a count of minus zero is 0 days', adult(cap('open_sparring', 0)), SPARRING, { hardOpenDaysIn7: -0 }),
  limits('seven-day-most-minus-zero', 'a most of minus zero is 0, and comes out as it went in', adult(cap('open_sparring', -0)), SPARRING, { hardOpenDaysIn7: 0 }),
  limits('seven-day-count-unknown-level', 'levels not known beside a 7-day number', adult(cap(null, 2)), UNKNOWN, { hardOpenDaysIn7: 0 }),
  limits('seven-day-only', 'a cap with a 7-day number and no stage', adult(cap(null, 1)), SPARRING, { hardOpenDaysIn7: 1 }),
  limits('minor-seven-day-past', 'a minor at the 7-day number', minor(cap('open_sparring', 1)), SPARRING, { hardOpenDaysIn7: 1 }),
  limits('minor-count-failed', 'a minor whose days could not be counted: the count is not a limit, so the list stands', minor(cap('open_sparring', 2)), SPARRING, { hardOpenDaysIn7: 'unavailable' }),

  // ── a level not known is at least what can be read of it ──
  limits('floor-workout-past-stage', 'a workout with a free-text step is past the stage its readable levels pass', adult(cap('conditioned', null)), [
    workout('fake-workout-floor-a', [item({ storedLevel: 'open_sparring' }), item({ freeText: true })]),
    workout('fake-workout-floor-b', [item({ storedLevel: 'light_technical' }), item({ freeText: true, storedLevel: 'controlled_sparring' })]),
    workout('fake-workout-floor-c', [item({ storedLevel: 'light_technical' }), item({ freeText: true })]),
  ]),
  limits('floor-drill-past-stage', 'a drill whose demand level cannot be read is past the stage its own level passes', adult(cap('light_technical', null)),
    [drill('fake-drill-f', 'open_sparring', 'B', { A: 'none', B: null }), drill('fake-drill-g', 'none', 'B', { A: 'none', B: null })]),
  ...[1, 2].map((days) => limits(`floor-seven-day-${days}-of-2`, 'a level not known at the 7-day edge: only a sparring-level floor passes it', adult(cap(null, 2)),
    [drill('fake-drill-h', 'controlled_sparring', 'B', { B: null }), drill('fake-drill-i', 'conditioned', 'B', { B: null }), drill('fake-drill-j', null, 'A', { A: null })],
    { hardOpenDaysIn7: days })),
  limits('floor-demand-record-null', 'a demand record that cannot be read: past both by the drill\'s own level', adult(cap('conditioned', 2)),
    [drill('fake-drill-k', 'open_sparring', 'A', null as unknown as Out)], { hardOpenDaysIn7: 5 }),
  limits('minor-floor-past-stage', 'a minor\'s workout with a free-text step, past the stage', minor(cap('conditioned', 2)),
    [workout('fake-workout-floor-a', [item({ storedLevel: 'open_sparring' }), item({ freeText: true })])]),

  // ── heat and supervision: the coach's "fits this limit" ──
  limits('confirm-none', 'heat and supervision set, nothing confirmed', heatSet, ONE, { confirmations: [] }),
  limits('confirm-both', 'both confirmed for this option and row', heatSet, ONE),
  limits('confirm-heat-only', 'heat confirmed, supervision not', heatSet, ONE, { confirmations: fits(['fake-drill-a']).slice(0, 1) }),
  limits('confirm-stale-row', 'a confirmation of the limit before it changed', heatSet, ONE, { confirmations: fits(['fake-drill-a'], ['fake-heat-1', SUPERVISION.limit_id]) }),
  limits('confirm-other-option', 'a confirmation of another option', heatSet, ONE, { confirmations: fits(['fake-drill-z']) }),
  limits('confirm-does-not-fit', 'the coach answers it does not fit', heatSet, ONE, {
    confirmations: [...fits(['fake-drill-a']).slice(1), { optionKey: 'fake-drill-a', limitType: 'heat_exposure_minutes_per_session', limitId: HEAT.limit_id, answer: 'does_not_fit' }] }),
  limits('confirm-changed-to-not-fit', 'fits, then does not: the later answer stands', heatSet, ONE, {
    confirmations: [...fits(['fake-drill-a']), { optionKey: 'fake-drill-a', limitType: 'supervision', limitId: SUPERVISION.limit_id, answer: 'does_not_fit' }] }),
  limits('confirm-changed-to-fit', 'does not fit, then fits: the later answer stands', heatSet, ONE, {
    confirmations: [{ optionKey: 'fake-drill-a', limitType: 'supervision', limitId: SUPERVISION.limit_id, answer: 'does_not_fit' }, ...fits(['fake-drill-a'])] }),
  limits('confirm-workout', 'a workout waits for the same answers', heatSet, [workout('fake-workout-a', [item()])], { confirmations: [] }),
  limits('confirm-equal-ids', 'heat and supervision rows with one id: an answer is for its own limit', adult(null, {
    heat_exposure_minutes_per_session: { ...HEAT, limit_id: 'fake-same-2' }, supervision: { ...SUPERVISION, limit_id: 'fake-same-2' } }), ONE, {
    confirmations: [{ optionKey: 'fake-drill-a', limitType: 'heat_exposure_minutes_per_session', limitId: 'fake-same-2', answer: 'fits' }] }),

  // ── several at once ──
  limits('past-and-unconfirmed', 'past the stage and not confirmed: listed as past, both kept', minor(cap('light_technical', 2)), LADDER, { confirmations: [] }),
  limits('past-and-not-counted', 'past the stage, days not counted', adult(cap('conditioned', 2)), SPARRING, { hardOpenDaysIn7: 'unavailable' }),
  limits('past-twice', 'past the stage and the 7-day number', adult(cap('conditioned', 1)), SPARRING, { hardOpenDaysIn7: 4 }),
  limits('not-ordered-and-unconfirmed', 'not ordered and not confirmed', adult('unavailable', { heat_exposure_minutes_per_session: HEAT }), ONE, { confirmations: [] }),
  limits('no-options', 'nothing to list', minor(), []),
  limits('minor-step-null', 'a minor\'s workout with a step that is null: not known, so not ordered', minor(), [workout('fake-workout-null-step', [item(), null as unknown as WorkoutItemContact])]),
  limits('adult-step-null', 'an adult with no limits set, a workout with a step that is null: it may be free text, so not ordered',
    adult(), [workout('fake-workout-null-step', [item(), null as unknown as WorkoutItemContact])]),
  limits('adult-steps-not-a-list', 'an adult with no limits set, a workout whose steps are not a list: not ordered',
    adult(), [{ key: 'fake-workout-no-list', kind: 'workout', items: null } as unknown as ImprovementOption]),
  limits('adult-step-a-list', 'an adult with no limits set, a workout with a step that is a list: an object with no free-text mark, so held back as free text',
    adult(), [workout('fake-workout-list-step', [item(), [] as unknown as WorkoutItemContact])]),
  limits('kind-unknown', 'an option of a kind that is none of the three is read as a workout, but only a workout is held back for its steps',
    adult(), [{ ...drill('fake-other', 'none'), kind: 'other', items: [item({ freeText: true })] } as unknown as ImprovementOption]),
  limits('duplicate-key', 'two options under one key: thrown, never listed', adult(), [drill('fake-drill-a', 'none'), drill('fake-drill-a', 'conditioned')]),
  limits('duplicate-key-stopped', 'two options under one key on a list that stops: the stop comes first', minor(null), [drill('fake-drill-a', 'none'), drill('fake-drill-a', 'conditioned')]),
  limits('keys-not-text', 'keys 1 and true are two keys, and an answer for true is not one for 1 (Python reads True == 1)', heatSet,
    [{ ...drill('fake-drill-a', 'none'), key: 1 } as unknown as ImprovementOption, { ...drill('fake-drill-b', 'none'), key: true } as unknown as ImprovementOption],
    { confirmations: fits([true as unknown as string]) }),
  limits('empty-objects-are-true', 'a cap that is an empty object is not null: a cap whose stage and 7-day number cannot be read (Python\'s if cap: would read none)', adult({} as unknown as Cap), SPARRING),

  // ── more places a copy could be wrong and still pass (fresh-context review of b0e87126) ──
  limits('empty-cap-level-unknown', 'an empty cap is not null, so with levels not known a contact limit applies (Python\'s bool({}) is false)',
    adult({} as unknown as Cap), UNKNOWN),
  limits('reading-left-out', 'a reading left out (key absent) is a refused read', undefined as unknown as null),
  limits('reading-false', 'a reading of false is a refused read', false as unknown as null),
  limits('reading-nan', 'a reading of NaN is a refused read: NaN is falsy', NaN as unknown as null),
  limits('no-row-record-cap-unread', 'no row record (key absent) and a cap not read: the early stop names all five', withRows(adult('unavailable'), undefined)),
  limits('minor-stage-blank', 'a minor whose stage is empty text: set, so not missing, but not a rung', minor(cap('', 2))),
  limits('minor-stage-left-out', 'a minor whose cap has no stage (key absent): unreadable, not missing', minor(leaveOut(cap(null, 2), 'highest_allowed_stage'))),
  limits('adult-stage-blank-unknown', 'an adult whose stage is empty text, with levels not known: a contact limit applies', adult(cap('', null)), UNKNOWN),
  limits('minor-row-id-number', 'a minor whose heat row id is a number: not text, so unreadable', minor(undefined, { heat_exposure_minutes_per_session: { ...HEAT, limit_id: 1 as unknown as string } })),
  limits('minor-supervision-all-whitespace', 'words made of every character JavaScript trim removes are blank', minor(undefined, { supervision: { ...SUPERVISION, value_text: JS_WHITESPACE } }), ONE),
  limits('minor-supervision-u180e', 'words that are only U+180E are not blank: trim keeps it', minor(undefined, { supervision: { ...SUPERVISION, value_text: '\u180e' } }), ONE),
  limits('minor-supervision-u200b', 'words that are only U+200B are not blank: trim keeps it', minor(undefined, { supervision: { ...SUPERVISION, value_text: '\u200b' } }), ONE),
  limits('not-read-order', 'limits not read are named in the order found: the minor limits, then the cap', adult('unavailable', { supervision: { ...SUPERVISION, value_text: '' } }), ONE),
  limits('adult-steps-an-object', 'an adult with no limits set, a workout whose steps are an object, not a list: not ordered',
    adult(), [{ key: 'fake-workout-object', kind: 'workout', items: {} } as unknown as ImprovementOption]),
  limits('key-and-kind-left-out', 'an option with no key and one with no kind (keys absent): each is left out of its answer too',
    adult(), [leaveOut(drill('fake-drill-x', 'none'), 'key'), leaveOut(drill('fake-drill-y', 'none'), 'kind')]),
  limits('cap-id-left-out', 'a cap with no id (key absent), passed: the limit id is left out of the answer', adult(leaveOut(cap('conditioned', null), 'cap_id')), SPARRING),
  limits('floor-from-step-drill', 'a workout with a free-text step is past the stage its other step\'s drill passes', adult(cap('conditioned', null)),
    [workout('fake-workout-floor-d', [item({ freeText: true }), item({ drillLevel: 'open_sparring', demandLevels: { A: 'open_sparring' } })])]),
  limits('floor-drill-from-demand', 'a drill with no demand level chosen, one unreadable, is past the stage its readable one passes', adult(cap('conditioned', null)),
    [drill('fake-drill-l', 'none', null, { A: 'open_sparring', B: null })]),
  limits('minor-ask-past-stage', 'a minor with no 7-day number is asked for it, also when the sparring options are past the stage', minor(cap('conditioned', null)), SPARRING),
  limits('confirm-answer-other', 'an answer that is neither fits nor does_not_fit is no answer', heatSet, ONE,
    { confirmations: fits(['fake-drill-a']).map((c) => ({ ...c, answer: 'maybe' as 'fits' })) }),
  limits('confirm-answer-left-out', 'an answer left out (key absent) is no answer', heatSet, ONE, { confirmations: fits(['fake-drill-a']).map((c) => leaveOut(c, 'answer')) }),
  limits('keys-objects', 'two keys that are empty objects are two keys: an object equals only itself', adult(), [keyed({}, drill('fake-drill-x', 'none')), keyed({}, drill('fake-drill-y', 'none'))]),
  limits('keys-lists', 'two keys that are empty lists are two keys', adult(), [keyed([], drill('fake-drill-x', 'none')), keyed([], drill('fake-drill-y', 'none'))]),
  limits('keys-numbers-twice', 'two options under the number key 1000 share one key: thrown', adult(), [keyed(1000, drill('fake-drill-x', 'none')), keyed(1000, drill('fake-drill-y', 'none'))]),
  limits('keys-nan-twice', 'two options keyed NaN share one key to a Set (SameValueZero), though NaN !== NaN: thrown', adult(), [keyed(NaN, drill('fake-drill-x', 'none')), keyed(NaN, drill('fake-drill-y', 'none'))]),
  limits('key-number-confirmed', 'a number key 2.5 is matched by answers for 2.5', heatSet, [keyed(2.5, drill('fake-drill-x', 'none'))], { confirmations: fits([2.5 as unknown as string]) }),
  limits('seven-day-beyond-2-53', 'numbers are doubles: 2**53 days plus one is 2**53, not past a most of 2**53 (a Python int is exact)',
    adult(cap('open_sparring', 2 ** 53)), SPARRING, { hardOpenDaysIn7: 2 ** 53 }),

  // ── after the outside reviews of #3230 (8251155821) ──
  notAList('options-an-object', 'options that are an object, not a list: the TypeScript throws a TypeError, written {"jsError": "TypeError"}', { 'fake-option': {} }),
  notAList('options-an-object-two-keys', 'options that are an object with two keys: not iterable, so a TypeError, not two options with no key', { 'fake-option-a': {}, 'fake-option-b': {} }),
  notAList('options-one-letter', 'options that are text are read one letter at a time, then refused where map is called: a TypeError', 'x'),
  notAList('options-two-letters', 'options that are two letters: neither letter has a key, so the two share one, which is thrown first', 'xy'),
  limits('confirmations-an-object', 'confirmations that are an object, not a list, where a limit is set: a TypeError', heatSet, ONE, { confirmations: {} as unknown as FitConfirmation[] }),
  limits('confirmations-text', 'confirmations that are text, where a limit is set: a TypeError', heatSet, ONE, { confirmations: 'x' as unknown as FitConfirmation[] }),
  limits('confirmations-an-object-no-limit', 'confirmations that are an object where no limit is set are never read', adult(), ONE, { confirmations: {} as unknown as FitConfirmation[] }),
  limits('confirmation-keyed-nan', 'an answer for the key NaN clears nothing: NaN !== NaN', heatSet, [keyed(NaN, drill('fake-drill-x', 'none'))], { confirmations: fits([NaN as unknown as string]) }),
  limits('keys-minus-zero-and-zero', 'keys -0 and 0 are one key to a Set (SameValueZero): thrown', adult(), [keyed(-0, drill('fake-drill-x', 'none')), keyed(0, drill('fake-drill-y', 'none'))]),
  limits('key-minus-zero-confirmed-by-zero', 'an answer for 0 is one for the key -0 (-0 === 0), and the key comes out as -0', heatSet, [keyed(-0, drill('fake-drill-x', 'none'))], { confirmations: fits([0 as unknown as string]) }),
  limits('adult-cap-false', 'a cap of false is not null: its stage and 7-day number cannot be read, and with levels not known a contact limit applies', adult(false as unknown as Cap), [...SPARRING, ...UNKNOWN]),
  limits('kind-unknown-to-confirm', 'an option of a kind that is none of the three still needs the limits set confirmed', heatSet,
    [{ ...drill('fake-other', 'none'), kind: 'other', items: [item()] } as unknown as ImprovementOption], { confirmations: [] }),

  // ── after the delta review of #3238 ──
  notAList('options-one-astral-letter', 'options that are one letter outside the BMP: for ... of reads it as one, not as two UTF-16 units that would share a key, so map is refused: a TypeError', '\ud83d\ude00'),
  notAList('options-empty-text', 'options that are empty text: for ... of reads nothing, then map is refused: a TypeError', ''),
  notAList('options-null', 'options that are null: for ... of throws a TypeError', null),
  notAList('options-same-letter-twice', 'options that are one letter twice: for ... of reads both, neither has a key, so the two share one: thrown', 'xx'),
  limits('confirmations-null', 'confirmations that are null, where a limit is set: a TypeError, not no answers', heatSet, ONE, { confirmations: null as unknown as FitConfirmation[] }),
  limits('confirmation-null', 'one confirmation that is null, where a limit is set: reading its optionKey throws a TypeError', heatSet, ONE, { confirmations: [null as unknown as FitConfirmation] }),
  limits('minor-limits-null', 'minorLimits that is null, not unavailable: reading its limits throws a TypeError', { ...adult(), minorLimits: null as unknown as MinorLimits }),
  level('option-null', 'an option that is null: reading its kind throws a TypeError', null as unknown as ImprovementOption),
  limits('cap-id-minus-zero', 'a cap id that is a number is passed through as it is: -0 comes out as -0 in the limit it is past',
    adult({ ...cap('none', null), cap_id: -0 as unknown as string }), [drill('fake-drill-a', 'light_technical')]),

  // ── the level an option is compared at ──
  level('drill-own', 'a drill at its own level', drill('fake-drill-a', 'conditioned', 'A', { A: 'light_technical' })),
  level('drill-demand-above', 'a demand level above the drill', drill('fake-drill-a', 'none', 'C', { A: 'none', C: 'controlled_sparring' })),
  level('drill-no-scale', 'no demand level chosen: the highest', drill('fake-drill-a', 'none', null, { A: 'light_technical', B: 'open_sparring', C: 'conditioned' })),
  level('drill-no-scale-none', 'no demand level chosen and none on the drill', drill('fake-drill-a', 'conditioned', null, {})),
  level('drill-scale-no-row', 'a demand level with no row', drill('fake-drill-a', 'light_technical', 'C', { A: 'none', B: 'none' })),
  level('drill-scale-off-list', 'a demand level that is not A to C', drill('fake-drill-a', 'light_technical', 'D', { D: 'none' })),
  level('drill-scale-left-out', 'a demand level left out (key absent) is not "none chosen": it cannot be read',
    leaveOut(drill('fake-drill-a', 'none', 'A', { A: 'none', B: 'conditioned' }), 'scaleLevel')),
  level('drill-level-null', 'a drill level that could not be read', drill('fake-drill-a', null, 'A', { A: 'none' })),
  level('drill-level-off-ladder', 'a drill level off the ladder', drill('fake-drill-a', 'heavy', 'A', { A: 'none' })),
  level('drill-demand-null', 'the chosen demand level could not be read', drill('fake-drill-a', 'none', 'B', { A: 'none', B: null })),
  level('drill-no-scale-one-null', 'no demand level chosen, one unreadable', drill('fake-drill-a', 'none', null, { A: 'none', B: null })),
  level('drill-demand-record-null', 'a demand record that is null cannot be read', drill('fake-drill-a', 'none', 'A', null as unknown as Out)),
  level('drill-demand-record-list', 'a demand record that is a list cannot be read', drill('fake-drill-a', 'none', null, ['open_sparring'] as unknown as Out)),
  level('drill-demand-record-empty-list', 'an empty list is not an empty demand record', drill('fake-drill-a', 'none', null, [] as unknown as Out)),
  level('drill-demand-record-number', 'a number is not a demand record', drill('fake-drill-a', 'none', null, 5 as unknown as Out)),
  level('drill-demand-key-off-list', 'a demand record naming a level that is not A to C cannot be read', drill('fake-drill-a', 'none', 'A', { A: 'none', c: 'open_sparring' })),
  level('drill-no-scale-key-off-list', 'the same, with no demand level chosen', drill('fake-drill-a', 'none', null, { A: 'none', D: 'open_sparring' })),
  level('workout-steps', 'the highest of the steps', workout('fake-workout-a', [item({ storedLevel: 'light_technical' }), item({ drillLevel: 'conditioned', scaleLevel: 'B', demandLevels: { B: 'none' } })])),
  level('workout-stored-above', 'a stored level above its drill', workout('fake-workout-a', [item({ storedLevel: 'open_sparring' })])),
  level('workout-no-scale', 'a step with no demand level: its drill\'s highest', workout('fake-workout-a', [item({ scaleLevel: null, demandLevels: { A: 'none', B: 'controlled_sparring' } })])),
  level('workout-free-text', 'a free-text step is not trusted', workout('fake-workout-a', [item(), item({ freeText: true, storedLevel: 'none', drillLevel: null, demandLevels: {} })])),
  level('workout-free-text-readable', 'a free-text step is not trusted even when every level on it reads', workout('fake-workout-a', [item(), item({ freeText: true })])),
  level('workout-free-text-not-boolean', 'a free-text mark that is neither true nor false is not trusted', workout('fake-workout-a', [item(), item({ freeText: null })])),
  level('workout-empty', 'a workout with no steps', workout('fake-workout-a', [])),
  level('workout-step-no-row', 'a step whose demand level has no row', workout('fake-workout-a', [item({ scaleLevel: 'B', demandLevels: { A: 'none' } })])),
  level('workout-stored-null', 'a stored level that could not be read', workout('fake-workout-a', [item({ storedLevel: null })])),
  level('workout-step-record-null', 'a step whose demand record is null', workout('fake-workout-a', [item({ demandLevels: null })])),
  level('workout-step-null', 'a step that is null cannot be read', workout('fake-workout-a', [item(), null as unknown as WorkoutItemContact])),
  level('workout-steps-not-a-list', 'steps that are not a list cannot be read', { key: 'fake-workout-a', kind: 'workout', items: null } as unknown as ImprovementOption),
  level('drill-scale-object', 'a demand level that is an object is not A to C', drill('fake-drill-a', 'none', {} as unknown as string, { A: 'none' })),
  level('drill-demand-left-out', 'a demand record left out (key absent) cannot be read', leaveOut(drill('fake-drill-a', 'none'), 'demandLevels')),
  level('nutrition', 'nutrition has no contact level', NUTRITION),
];

/** The cases whose answer is a TypeError the TypeScript throws on input it cannot read; anywhere else one is a fault. */
const TYPE_ERROR_CASES = new Set(['options-an-object', 'options-an-object-two-keys', 'options-one-letter', 'confirmations-an-object', 'confirmations-text',
  'options-one-astral-letter', 'options-empty-text', 'options-null', 'confirmations-null', 'confirmation-null', 'minor-limits-null', 'option-null']);

function run(c: GoldenCase): unknown {
  try {
    return c.fn === 'optionContactLevel'
      ? optionContactLevel(c.input.option as ImprovementOption)
      : checkImprovementLimits(c.input as ImprovementLimitsInput);
  } catch (error) {
    // The one throw the module makes on purpose is an answer; any other is a fault and fails the suite.
    if (error instanceof Error && error.message === 'duplicate_option_key') return { throws: error.message };
    if (error instanceof TypeError && TYPE_ERROR_CASES.has(c.id)) return { jsError: error.name };
    throw error;
  }
}

/** JSON has no NaN, Infinity or minus zero; a value that is one is written as a marker the Python test decodes. */
const marker = (_key: string, value: unknown) => (typeof value !== 'number' ? value
  : !Number.isFinite(value) ? { $nonFinite: String(value) } : Object.is(value, -0) ? { $minusZero: true } : value);

const OUTCOMES = CASES.map((c) => ({ ...c, expected: JSON.parse(JSON.stringify(run(c) ?? null, marker)) as unknown }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['improvementLimits.ts', 'shadowCoachRecommendation.ts', 'athleteContactCaps.ts', 'athleteMinorLimits.ts', 'medicalRestrictions.ts'].map((file) => `apps/web/src/server/pilot/${file}`),
    generatedBy: 'apps/web/src/server/pilot/improvementLimitsGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up limits, levels and answers. Inputs are JSON with every key present, except where a case '
      + 'says a key is left out (key absent). Undefined values and holes in a list cannot be written in JSON; improvementLimits.test.ts holds them. '
      + 'An athlete with no date of birth reaches this module as athleteIsMinor true. Blank text is JavaScript String.prototype.trim, '
      + 'not Python str.strip (U+FEFF is blank, U+001C is not). true and false are not numbers. '
      + '{"throws": message} is an answer: the call throws an Error with that message. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 0, absolute: 0 },
    contactStages: CONTACT_STAGES,
    sparringLevels: GATED_CONTACT_LEVELS,
    scaleLevels: SCALE_LEVELS,
    limitNames: LIMIT_NAMES,
  }).slice(0, -1);
  // Every character outside ASCII is written escaped, so the file holds no invisible character; it parses to the same text.
  const lines = OUTCOMES.map((c) => JSON.stringify(c, marker)
    .replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`));
  return `${head},\n"cases": [\n${lines.join(',\n')}\n]}\n`;
}

describe('improvement limits golden vectors', () => {
  const text = buildGolden();
  const checked = OUTCOMES.filter((c) => c.fn === 'checkImprovementLimits').map((c) => c.expected as Out);
  const listed = checked.filter((r) => r.kind === 'listed').flatMap((r) => r.options as Out[]);

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('each case read back from the committed file gets the answer the file holds, as the Python copy reads it', () => {
    const revive = (_key: string, value: unknown) => {
      const keys = value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
      if (keys.length === 1 && keys[0] === '$nonFinite') return Number((value as Out).$nonFinite);
      if (keys.length === 1 && keys[0] === '$minusZero') return -0;
      return value;
    };
    // The file, not the objects in memory: these can hold what JSON cannot (a shared reference, undefined in a list).
    const file = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'), revive) as { cases: (GoldenCase & { readonly expected: unknown })[] };
    expect(file.cases.map((c) => c.id)).toEqual(OUTCOMES.map((c) => c.id));
    for (const c of file.cases) {
      expect([c.id, JSON.stringify(run(c) ?? null, marker)]).toEqual([c.id, JSON.stringify(c.expected, marker)]);
    }
  });

  it('case ids are unique', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach both stops, every status, every reason and every limit passed', () => {
    expect([...new Set(checked.filter((r) => r.kind === 'stopped').map((r) => r.reason))].sort()).toEqual(['limits_not_set', 'limits_unavailable']);
    expect([...new Set(listed.map((o) => o.status))].sort()).toEqual(['clear', 'confirm_first', 'not_ordered', 'past_limit']);
    expect([...new Set(listed.flatMap((o) => (o.notOrdered as Out[]).map((r) => r.reason)))].sort())
      .toEqual(['contact_level_not_known', 'free_text_item', 'hard_open_days_not_counted', 'limit_not_read', 'no_7_day_number']);
    expect([...new Set(listed.flatMap((o) => (o.pastLimits as Out[]).map((p) => p.limit)))].sort())
      .toEqual(['heat_exposure_minutes_per_session', 'highest_allowed_stage', 'max_hard_open_sessions_per_7_days', 'supervision']);
    expect([...new Set(listed.flatMap((o) => (o.notOrdered as Out[]).filter((r) => r.reason === 'limit_not_read').map((r) => r.limit)))].sort())
      .toEqual(['heat_exposure_minutes_per_session', 'highest_allowed_stage', 'max_hard_open_sessions_per_7_days', 'supervision']);
    expect(checked.some((r) => r.kind === 'listed' && (r.askFor as string[]).length > 0)).toBe(true);
    expect(checked.filter((r) => r.throws !== undefined)).toEqual(Array(6).fill({ throws: 'duplicate_option_key' }));
    expect(OUTCOMES.filter((c) => (c.expected as Out | null)?.jsError !== undefined).map((c) => [c.id, c.expected]))
      .toEqual([...TYPE_ERROR_CASES].map((id) => [id, { jsError: 'TypeError' }]));
  });

  it('for a minor whose cap could be read, the list stops as "not set" exactly when a limit is named missing; nobody else\'s are named', () => {
    let minors = 0;
    for (const c of OUTCOMES.filter((o) => o.fn === 'checkImprovementLimits')) {
      const out = c.expected as Out;
      if (out.kind !== 'stopped') continue;
      const read = c.input.reading as ShadowAthleteLimits | null;
      if (!read || read.minorLimits === 'unavailable' || read.minorLimits.athleteIsMinor !== true) {
        expect([c.id, out.missing]).toEqual([c.id, []]);
        continue;
      }
      // An unreadable cap stops a minor's list before anything is counted missing (limitsStopReason).
      if (read.contactCap === 'unavailable') continue;
      minors += 1;
      expect([c.id, out.reason === 'limits_not_set']).toEqual([c.id, (out.missing as string[]).length > 0]);
    }
    expect(minors).toBeGreaterThanOrEqual(15);
  });
});
