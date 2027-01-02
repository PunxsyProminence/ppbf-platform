/**
 * The rules of improvementLimits.ts, each stated as a test (SHADOW_IMPROVE_DESIGN.md section 6). The golden
 * suite pins every answer; this one says why, and holds the facts a golden file cannot: that the list stop is
 * limitsStopReason's own, that a number JSON cannot hold is not a limit, and which modules of the app call it.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  checkImprovementLimits, type ImprovementLimitsInput, type ImprovementOption, optionContactLevel, WHERE_LIMIT_IS_SET,
} from './improvementLimits';
import { limitsStopReason } from './shadowCoachRecommendation';
import { ATHLETE_LIMITS_PAGE, SPARRING_CAPS_PAGE, type ShadowAthleteLimits } from './shadowContextBuilder';

jest.mock('./shadowCoachRecommendation', () => {
  const actual = jest.requireActual('./shadowCoachRecommendation');
  return { ...actual, limitsStopReason: jest.fn(actual.limitsStopReason) };
});
const mockStop = jest.mocked(limitsStopReason);

const SET_AT = '2026-12-01T15:00:00.000Z';
const HEAT = { limit_id: 'fake-heat', value_number: 20, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const CUT = { limit_id: 'fake-cut', value_number: 3, value_text: null, set_at: SET_AT, set_by_role: 'coach' as const };
const SUPERVISION = { limit_id: 'fake-sup', value_number: null, value_text: 'made-up words', set_at: SET_AT, set_by_role: 'coach' as const };
const CAP = { cap_id: 'fake-cap', highest_allowed_stage: 'conditioned' as const, max_hard_open_sessions_per_7_days: 2, set_at: SET_AT, set_by_role: 'coach' as const };
const NONE = { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null };

const minor: ShadowAthleteLimits = {
  athleteId: 'fake-athlete',
  minorLimits: { athleteIsMinor: true, limits: { heat_exposure_minutes_per_session: HEAT, weight_cut_max_percent_body_weight: CUT, supervision: SUPERVISION } },
  contactCap: CAP,
};
const adult: ShadowAthleteLimits = { athleteId: 'fake-athlete', minorLimits: { athleteIsMinor: false, limits: NONE }, contactCap: null };

const drill = (key: string, level: string): ImprovementOption => ({ key, kind: 'drill', drillLevel: level as never, scaleLevel: 'A', demandLevels: { A: level as never } });
const OPTIONS = [drill('d-none', 'none'), drill('d-light', 'light_technical'), drill('d-controlled', 'controlled_sparring'), { key: 'n', kind: 'nutrition' } as const];
const fitsAll = OPTIONS.flatMap((o) => [
  { optionKey: o.key, limitType: 'heat_exposure_minutes_per_session' as const, limitId: HEAT.limit_id, answer: 'fits' as const },
  { optionKey: o.key, limitType: 'supervision' as const, limitId: SUPERVISION.limit_id, answer: 'fits' as const }]);
const check = (reading: ShadowAthleteLimits | null, over: Partial<ImprovementLimitsInput> = {}) =>
  checkImprovementLimits({ reading, hardOpenDaysIn7: 0, options: OPTIONS, confirmations: fitsAll, ...over });
const listed = (result: ReturnType<typeof check>) => {
  if (result.kind !== 'listed') throw new Error(`expected a list, got ${result.kind}`);
  return result;
};
const status = (result: ReturnType<typeof check>) => Object.fromEntries(listed(result).options.map((o) => [o.key, o.status]));

afterEach(() => mockStop.mockClear());

describe('the list stop is limitsStopReason, reused', () => {
  it('asks limitsStopReason with the reading as given, and stops on its answer alone', () => {
    mockStop.mockReturnValueOnce('limits_not_set');
    const result = check(adult);
    expect(mockStop).toHaveBeenCalledWith(adult);
    expect(result).toEqual({ kind: 'stopped', reason: 'limits_not_set', missing: [], unreadable: [] });
  });

  it('a minor missing any of the four stops the list, which names what is missing', () => {
    const result = check({ ...minor, minorLimits: { athleteIsMinor: true, limits: { ...NONE, weight_cut_max_percent_body_weight: CUT } }, contactCap: null });
    expect(result).toEqual({ kind: 'stopped', reason: 'limits_not_set', missing: ['heat_exposure_minutes_per_session', 'supervision', 'highest_allowed_stage'], unreadable: [] });
  });

  it('a refused read stops the list and says nothing about limits', () => {
    expect(check(null)).toEqual({ kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: [] });
  });
});

describe('a limit that cannot be read is never read as "none"', () => {
  it('an adult\'s unreadable contact cap passes limitsStopReason, and the check beside it keeps what it may touch out of the ordering', () => {
    const reading: ShadowAthleteLimits = { ...adult, contactCap: 'unavailable' };
    expect(limitsStopReason(reading)).toBeNull();
    expect(status(check(reading))).toEqual({ 'd-none': 'clear', 'd-light': 'not_ordered', 'd-controlled': 'not_ordered', n: 'clear' });
  });

  it('a minor with a stored value that cannot be read: limitsStopReason passes it, and the list stops naming it', () => {
    const reading: ShadowAthleteLimits = { ...minor, contactCap: { ...CAP, highest_allowed_stage: 'full_contact' as never } };
    expect(limitsStopReason(reading)).toBeNull();
    expect(check(reading)).toEqual({ kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: ['highest_allowed_stage'] });
  });

  it.each([Infinity, -Infinity, NaN])('a heat number of %s, which JSON cannot hold, cannot be read', (value) => {
    const reading: ShadowAthleteLimits = { ...minor, minorLimits: { athleteIsMinor: true, limits: {
      heat_exposure_minutes_per_session: { ...HEAT, value_number: value }, weight_cut_max_percent_body_weight: CUT, supervision: SUPERVISION } } };
    expect(check(reading)).toEqual({ kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: ['heat_exposure_minutes_per_session'] });
  });

  it('a count that could not be taken is never 0', () => {
    const reading = { ...adult, contactCap: { ...CAP, highest_allowed_stage: 'open_sparring' as const, max_hard_open_sessions_per_7_days: 5 } };
    expect(status(check(reading, { hardOpenDaysIn7: 'unavailable' }))['d-controlled']).toBe('not_ordered');
    expect(status(check(reading, { hardOpenDaysIn7: 0 }))['d-controlled']).toBe('clear');
  });
});

describe('the 7-day number', () => {
  it('a minor with none set: sparring-level options are not ordered and it is asked for; an adult with none set is not', () => {
    const noNumber = { ...CAP, highest_allowed_stage: 'open_sparring' as const, max_hard_open_sessions_per_7_days: null };
    const forMinor = listed(check({ ...minor, contactCap: noNumber }));
    expect(forMinor.askFor).toEqual(['max_hard_open_sessions_per_7_days']);
    expect(status(forMinor)).toEqual({ 'd-none': 'clear', 'd-light': 'clear', 'd-controlled': 'not_ordered', n: 'clear' });
    const forAdult = listed(check({ ...adult, contactCap: noNumber }));
    expect(forAdult.askFor).toEqual([]);
    expect(forAdult.options.every((o) => o.status === 'clear')).toBe(true);
  });

  it('one more hard or open day past the most is past it, and the count itself is never in the answer', () => {
    const reading = { ...adult, contactCap: { ...CAP, highest_allowed_stage: 'open_sparring' as const, max_hard_open_sessions_per_7_days: 3 } };
    expect(status(check(reading, { hardOpenDaysIn7: 2 }))['d-controlled']).toBe('clear');
    const past = listed(check(reading, { hardOpenDaysIn7: 3 })).options.find((o) => o.key === 'd-controlled');
    expect(past?.pastLimits).toEqual([{ limit: 'max_hard_open_sessions_per_7_days', limitId: 'fake-cap', most: 3 }]);
    expect(JSON.stringify(check(reading, { hardOpenDaysIn7: 7919 }))).not.toContain('7919');
  });
});

describe('an option past a limit is listed, never dropped', () => {
  it('every option comes back, in the order given, past a limit or not', () => {
    const result = listed(check(minor));
    expect(result.options.map((o) => o.key)).toEqual(OPTIONS.map((o) => o.key));
    expect(result.options.find((o) => o.key === 'd-controlled')).toMatchObject({
      status: 'past_limit', pastLimits: [{ limit: 'highest_allowed_stage', highestAllowedStage: 'conditioned', optionLevel: 'controlled_sparring' }] });
  });

  it('heat and supervision wait for the coach, per option and per limit row; "does not fit" is past the limit', () => {
    expect(status(check(minor, { confirmations: [] }))['d-light']).toBe('confirm_first');
    expect(status(check(minor, { confirmations: fitsAll.map((c) => ({ ...c, limitId: `${c.limitId}-old` })) }))['d-light']).toBe('confirm_first');
    const notFit = fitsAll.map((c) => (c.optionKey === 'd-light' && c.limitType === 'supervision' ? { ...c, answer: 'does_not_fit' as const } : c));
    expect(status(check(minor, { confirmations: notFit }))['d-light']).toBe('past_limit');
  });
});

// Review R3188 (App Overwatch, #3188 comment 8224185253): input JSON cannot carry, so no golden case can hold it.
describe('what cannot be read stays unread, never "none"', () => {
  const unpicked = (demandLevels: Record<string, unknown>): ImprovementOption =>
    ({ key: 'd-unpicked', kind: 'drill', drillLevel: 'none', scaleLevel: null, demandLevels } as never);
  const STEP = { storedLevel: 'none', freeText: false, drillLevel: 'none', scaleLevel: 'A', demandLevels: { A: 'none' } };
  const workout = (items: unknown, key = 'w'): ImprovementOption => ({ key, kind: 'workout', items } as never);
  const fitsFor = (key: string) => [
    { optionKey: key, limitType: 'heat_exposure_minutes_per_session' as const, limitId: HEAT.limit_id, answer: 'fits' as const },
    { optionKey: key, limitType: 'supervision' as const, limitId: SUPERVISION.limit_id, answer: 'fits' as const }];
  const only = (reading: ShadowAthleteLimits | null, option: ImprovementOption) =>
    listed(checkImprovementLimits({ reading, hardOpenDaysIn7: 0, options: [option], confirmations: fitsFor(option.key) })).options[0];

  it('R3188-01: with no demand level chosen, a demand level held as undefined is not known, as null is', () => {
    expect(optionContactLevel(unpicked({ A: 'none' }))).toBe('none');
    expect(optionContactLevel(unpicked({ A: 'none', B: null }))).toBe('not_known');
    expect(optionContactLevel(unpicked({ A: 'none', B: undefined }))).toBe('not_known');
    expect(only(minor, unpicked({ A: 'none' })).status).toBe('clear');
    expect(only(minor, unpicked({ A: 'none', B: undefined }))).toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'contact_level_not_known' }] });
    // The same in a workout step whose demand level is picked at delivery.
    const unpickedStep = { ...STEP, scaleLevel: null, demandLevels: { A: 'none', B: undefined } };
    expect(optionContactLevel(workout([{ ...unpickedStep, demandLevels: { A: 'none' } }]))).toBe('none');
    expect(optionContactLevel(workout([unpickedStep]))).toBe('not_known');
    expect(only(minor, workout([unpickedStep]))).toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'contact_level_not_known' }] });
  });

  it('R3188-02: a hole in a workout\'s steps, or a step that is not one, is a step that cannot be read', () => {
    const holed = [STEP, , ];
    expect(optionContactLevel(workout([STEP]))).toBe('none');
    for (const items of [holed, [STEP, undefined], [STEP, null], [STEP, 'step'], null, undefined]) {
      expect([items, optionContactLevel(workout(items))]).toEqual([items, 'not_known']);
    }
    expect(only(minor, workout([STEP])).status).toBe('clear');
    expect(only(minor, workout(holed))).toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'contact_level_not_known' }] });
    expect(only(minor, workout([STEP, undefined]))).toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'contact_level_not_known' }] });
    // An adult with no limits set: a step that cannot be read may be free text, so the workout is held back for anyone.
    expect(only(adult, workout([STEP])).status).toBe('clear');
    for (const items of [holed, [STEP, undefined], [STEP, null], null]) {
      expect([items, only(adult, workout(items))]).toEqual([items, expect.objectContaining({
        status: 'not_ordered', notOrdered: [{ reason: 'contact_level_not_known' }] })]);
    }
    // The steps that can be read still count: an open-sparring step beside a hole passes a conditioned stage.
    expect(only(minor, workout([{ ...STEP, storedLevel: 'open_sparring' }, , ]))).toMatchObject({
      status: 'past_limit', pastLimits: [{ limit: 'highest_allowed_stage', optionLevel: 'open_sparring' }] });
  });

  it('a limit row left out of the reading cannot be read: a minor\'s list stops naming it, and an adult\'s holds back what it may touch', () => {
    const noSupervision = { heat_exposure_minutes_per_session: HEAT, weight_cut_max_percent_body_weight: CUT };
    const leftOut = { ...minor, minorLimits: { athleteIsMinor: true, limits: noSupervision } } as never as ShadowAthleteLimits;
    expect(check(leftOut)).toEqual({ kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: ['supervision'] });
    const adultLeftOut = { ...adult, minorLimits: { athleteIsMinor: false, limits: { weight_cut_max_percent_body_weight: null, supervision: null } } } as never as ShadowAthleteLimits;
    expect(only(adultLeftOut, OPTIONS[0])).toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'limit_not_read', limit: 'heat_exposure_minutes_per_session' }] });
  });

  it('a row with no id cannot be read, so a confirmation with no id never matches it', () => {
    const noId = { ...HEAT, limit_id: undefined } as never;
    const reading = { ...adult, minorLimits: { athleteIsMinor: false, limits: { ...NONE, heat_exposure_minutes_per_session: noId } } } as ShadowAthleteLimits;
    const confirmed = [{ optionKey: 'd-none', limitType: 'heat_exposure_minutes_per_session' as const, limitId: undefined as never, answer: 'fits' as const }];
    expect(listed(checkImprovementLimits({ reading, hardOpenDaysIn7: 0, options: [OPTIONS[0]], confirmations: confirmed })).options[0])
      .toMatchObject({ status: 'not_ordered', notOrdered: [{ reason: 'limit_not_read', limit: 'heat_exposure_minutes_per_session' }] });
    for (const id of [undefined, '', null, 7]) {
      const row = { ...HEAT, limit_id: id } as never;
      expect([id, check({ ...minor, minorLimits: { athleteIsMinor: true, limits: { heat_exposure_minutes_per_session: row, weight_cut_max_percent_body_weight: CUT, supervision: SUPERVISION } } })])
        .toEqual([id, { kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: ['heat_exposure_minutes_per_session'] }]);
    }
  });

  it.each([[true, undefined], [false, undefined], [true, null], [false, null]])('minor limits with no record of rows (minor: %s, rows: %s) stop the list as unreadable, without asking limitsStopReason', (isMinor, rows) => {
    const reading = { ...minor, minorLimits: { athleteIsMinor: isMinor, limits: rows } } as never as ShadowAthleteLimits;
    expect(check(reading)).toEqual({ kind: 'stopped', reason: 'limits_unavailable', missing: [],
      unreadable: ['heat_exposure_minutes_per_session', 'weight_cut_max_percent_body_weight', 'supervision'] });
    expect(mockStop).not.toHaveBeenCalled();
  });
});

describe('where each limit is set', () => {
  it('heat, weight cut and supervision on the athlete limits page; stage and the 7-day number on the sparring caps page', () => {
    expect(WHERE_LIMIT_IS_SET).toEqual({
      heat_exposure_minutes_per_session: ATHLETE_LIMITS_PAGE,
      weight_cut_max_percent_body_weight: ATHLETE_LIMITS_PAGE,
      supervision: ATHLETE_LIMITS_PAGE,
      highest_allowed_stage: SPARRING_CAPS_PAGE,
      max_hard_open_sessions_per_7_days: SPARRING_CAPS_PAGE,
    });
  });
});

describe('the level an option is compared at', () => {
  it('a drill at the higher of its own and its demand level\'s; a free-text step is not trusted', () => {
    expect(optionContactLevel({ key: 'x', kind: 'drill', drillLevel: 'none', scaleLevel: 'B', demandLevels: { A: 'none', B: 'conditioned' } })).toBe('conditioned');
    expect(optionContactLevel({ key: 'x', kind: 'workout', items: [
      { storedLevel: 'none', freeText: true, drillLevel: 'none', scaleLevel: 'A', demandLevels: { A: 'none' } }] })).toBe('not_known');
  });
});

// Who calls the module, by name. A text scan of every non-test source under apps/web, its root files included, as
// shadowChainWiring.test.ts does; a caller added later turns this red on purpose, in the slice that wires it.
describe('the modules of the app that call it', () => {
  const WEB_ROOT = path.resolve(__dirname, '../../..');
  const SOURCE = /\.[cm]?[jt]sx?$/;
  const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
  // Any import or require of either file, with or without an extension, in any quote: 'x', "x", `x`.
  const NAMED = /improvementLimits(Loader)?(\.[cm]?[jt]sx?)?['"`]/;
  // One walk, so the files it is shown to reach are the files it searched.
  const walk = (folder: string, scan: { visited: Set<string>; found: string[] }, withTests = false) => {
    for (const entry of fs.readdirSync(path.join(WEB_ROOT, folder), { withFileTypes: true })) {
      const relative = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(relative, scan, withTests);
      } else if (SOURCE.test(entry.name) && (withTests || !TEST.test(entry.name))) {
        scan.visited.add(relative);
        if (NAMED.test(fs.readFileSync(path.join(WEB_ROOT, relative), 'utf8'))) scan.found.push(relative);
      }
    }
    return scan;
  };
  const scan = walk('', { visited: new Set<string>(), found: [] });

  it('the scan sees each way of naming the files', () => {
    for (const text of ["from './improvementLimits'", 'from "../pilot/improvementLimitsLoader"', "require('./improvementLimits.js')",
      'import(`./improvementLimitsLoader.ts`)']) expect([text, NAMED.test(text)]).toEqual([text, true]);
    expect(NAMED.test("from './improvementLimitsGolden'")).toBe(false);
  });

  it('the scan searched the root files and each of app, components, lib and scripts, and skipped the tests', () => {
    expect(['instrumentation.ts', 'next.config.ts', 'src/server/pilot/improvementLimitsLoader.ts', 'src/server/pilot/improvementLimits.ts']
      .filter((file) => !scan.visited.has(file))).toEqual([]);
    expect(['app', 'components', 'lib', 'scripts'].filter((folder) => ![...scan.visited].some((file) => file.startsWith(`${folder}/`)))).toEqual([]);
    expect(scan.visited.has('src/server/pilot/improvementLimits.test.ts')).toBe(false);
  });

  it('the same walk finds a file that imports the module: here, with tests let in, this suite and the golden one', () => {
    const withTests = walk('src/server/pilot', { visited: new Set<string>(), found: [] }, true);
    expect(withTests.found).toEqual(expect.arrayContaining(['src/server/pilot/improvementLimits.test.ts', 'src/server/pilot/improvementLimitsGolden.test.ts']));
  });

  // Slice 11's improvementGather.ts and its loader, slice 12's draft writer, and the three that read every limit again: slice
  // 13's outcomes before an option is accepted, slice 14's issue before it is given out, and slice 15b's answer before a
  // list is shown, whose route takes where each limit is set from here. The gather suite names whatever in the app calls
  // any of them.
  it('no non-test source under apps/web imports the module or its loader, but the gather module, its loader, the writer, the outcomes, the issue, the answer with its route, and the types of its words and of what was chosen', () => {
    expect([...scan.found].sort()).toEqual(['app/api/pilot/shadow/options/route.ts', 'components/gapOptionsWords.ts', 'src/server/pilot/improvementDrafts.ts', 'src/server/pilot/improvementGather.ts',
      'src/server/pilot/improvementGatherLoader.ts', 'src/server/pilot/improvementIssue.ts', 'src/server/pilot/improvementOpenChoices.ts', 'src/server/pilot/improvementOptionsAnswer.ts',
      'src/server/pilot/improvementOutcomes.ts']);
  });
});
