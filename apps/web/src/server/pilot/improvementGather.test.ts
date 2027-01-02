/**
 * The rules of improvementGather.ts that the golden vectors cannot show (SHADOW_IMPROVE_DESIGN.md section 5; App
 * Overwatch's GO 8227113102 on #3005): limits first, the design's own words, the words the module never uses, and
 * which modules of the app call it. improvementGatherGolden.test.ts holds the lists themselves.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  GATHER_WORDS, type GatherDrill, type GatherInput, gatherImprovementOptions, gatherOptionKey, limitsGate,
} from './improvementGather';
import { checkImprovementLimits } from './improvementLimits';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';
import type { ShadowAthleteLimits } from './shadowContextBuilder';

const NO_LIMITS = { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null };
const minorWithNoLimits: ShadowAthleteLimits = { athleteId: 'fake-athlete', minorLimits: { athleteIsMinor: true, limits: NO_LIMITS }, contactCap: null };
const adult: ShadowAthleteLimits = { athleteId: 'fake-athlete', minorLimits: { athleteIsMinor: false, limits: NO_LIMITS }, contactCap: null };

describe('limits first', () => {
  // Every part of the input but the limits throws when it is read, the target too.
  const untouchable = (reading: ShadowAthleteLimits | null): GatherInput => {
    const input = { limits: { reading, hardOpenDaysIn7: 0 } };
    for (const part of ['target', 'harderThan', 'drills', 'gymDrills', 'easierLinks', 'templates', 'earlierWork', 'uncodedDrills']) {
      Object.defineProperty(input, part, { get: () => { throw new Error(`read ${part}`); }, enumerable: true });
    }
    return input as unknown as GatherInput;
  };

  it('a stopped reading is returned as slice 1 gave it, and nothing else in the input is read', () => {
    for (const reading of [minorWithNoLimits, null, { ...adult, minorLimits: 'unavailable' as const }]) {
      const gate = limitsGate({ reading, hardOpenDaysIn7: 0 });
      expect(gate.kind).toBe('stopped');
      expect(gatherImprovementOptions(untouchable(reading))).toEqual(gate);
    }
  });

  it('the guard is real: a reading that lists does read the rest', () => {
    expect(() => gatherImprovementOptions(untouchable(adult))).toThrow(/^read /);
  });

  it('the gate is slice 1 asked with no options and no confirmations', () => {
    for (const reading of [minorWithNoLimits, adult, null]) {
      for (const hardOpenDaysIn7 of [0, 'unavailable' as const, null]) {
        expect(limitsGate({ reading, hardOpenDaysIn7 })).toEqual(checkImprovementLimits({ reading, hardOpenDaysIn7, options: [], confirmations: [] }));
      }
    }
  });
});

describe('the key', () => {
  it('carries the kind, lineage, version and demand level, so a confirmation at A never clears C', () => {
    const keys = [
      { kind: 'drill' as const, lineage: 'jab', version: 1, demandLevel: 'A' as const },
      { kind: 'drill' as const, lineage: 'jab', version: 1, demandLevel: 'C' as const },
      { kind: 'drill' as const, lineage: 'jab', version: 2, demandLevel: 'A' as const },
      { kind: 'workout' as const, lineage: 'jab', version: 1, demandLevel: null },
      { kind: 'drill' as const, lineage: 'jab:1', version: 1, demandLevel: null },
    ].map(gatherOptionKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('words', () => {
  const MODULE = fs.readFileSync(path.join(__dirname, 'improvementGather.ts'), 'utf8');
  const DESIGN = fs.readFileSync(path.resolve(__dirname, '../../../../../docs/current/SHADOW_IMPROVE_DESIGN.md'), 'utf8');
  // The words the work item rules out (8226801738 on #3005), as whole words: an underscore separates them too.
  const RULED_OUT = /(^|[^a-z])(worked|proved|failed|best|ready|recommended)([^a-z]|$)/i;
  // The module's own fixed text: every string in its source, comments removed.
  const strings = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    .match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];

  it('each fixed phrase is the design\'s own, quoted there as it is written here', () => {
    for (const words of Object.values(GATHER_WORDS)) expect([words, DESIGN.includes(`"${words}"`)]).toEqual([words, true]);
  });

  it('none of the module\'s own text uses a word the work item rules out', () => {
    const found = strings(MODULE);
    expect(found.length).toBeGreaterThan(40);
    expect(found.filter((text) => RULED_OUT.test(text))).toEqual([]);
  });

  it('the scan sees a ruled-out word in a string, with underscores too, and not in a comment', () => {
    expect(strings("const a = 'it worked'; // best\n/* ready */ const b = \"x_recommended\"; const c = `proved`;").filter((t) => RULED_OUT.test(t)))
      .toEqual(["'it worked'", '"x_recommended"', '`proved`']);
    expect(strings("'already done' 'bestow' 'unready'").filter((t) => RULED_OUT.test(t))).toEqual([]);
  });
});

// A parked drill (parkedDrills.ts) is hidden: nothing here may offer it. Only the athlete's own earlier work on one,
// while the gym itself still runs that drill, does.
describe('a parked drill', () => {
  const PARKED = Object.keys(PARKED_DRILL_LINEAGES)[0];
  const drill = (lineage: string, skill_id = 'SK-FAKE-02'): GatherDrill => ({
    drill_id: `lib-${lineage}`, lineage_id: lineage, version: 1, superseded_at: null, name: `Drill ${lineage}`, discipline: 'boxing',
    skill_id, contact_level: 'none', requires_coach_authorization: false, active: true,
    scale_levels: (['A', 'B'] as const).map((scale_level) => ({ scale_level, contact_level: 'none', authoring_state: 'authored' })),
    stop_rules: [], universal_stop_rules: [], cues: [{ cue_text: 'made-up cue' }], secondary_skills: [],
  });
  const HIDDEN = drill(PARKED, 'SK-FAKE-01');
  const SHOWN = drill('shown', 'SK-FAKE-01');
  const link = (drill_lineage_id: string, easier_lineage_id: string) => ({ drill_lineage_id, easier_lineage_id, removed_at: null });
  const workout: GatherInput['templates'][number] = {
    lineage_id: 't-parked', version: 1, name: 'Workout with a parked step', active: true, superseded_at: null, requires_coach_authorization: false,
    items: [{ ordinal: 1, drill_id: HIDDEN.drill_id, drill_lineage_id: PARKED, free_text_drill: null, scale_level: 'B', contact_level: 'none' }],
  };
  const done = { state: 'read' as const, executions: [{ option: { kind: 'drill' as const, lineage: PARKED, version: 1, demandLevel: 'A' as const }, delivery: 'delivered' as const }] };
  const list = (over: Partial<GatherInput>) => {
    const result = gatherImprovementOptions({
      target: { kind: 'behaviour', behaviourKey: 'bk_fake', skillId: 'SK-FAKE-01' }, harderThan: null, limits: { reading: adult, hardOpenDaysIn7: 0 },
      drills: [HIDDEN, SHOWN], gymDrills: [], easierLinks: [], templates: [], earlierWork: { state: 'read', executions: [] }, uncodedDrills: 0, ...over,
    });
    if (result.kind !== 'listed') throw new Error(result.kind);
    const options = [...result.options, ...result.pastALimit];
    const facts = options.flatMap((o) => (o.drill ? [[o.identity.lineage, o.drill.hidden]] : o.workout!.steps.map((s) => [s.drill?.lineage, s.drill?.hidden])));
    return {
      lineages: [...new Set(options.map((option) => option.identity.lineage))].sort(), notes: result.notes.map((note) => note.note),
      said: result.notes, hidden: Object.fromEntries(facts) as Record<string, boolean>,
    };
  };

  it('is not brought in by its skill code', () => {
    expect(list({}).lineages).toEqual(['shown']);
  });

  it('is not brought in by a recorded easier link, and the note says hidden, never no current version', () => {
    const got = list({ easierLinks: [link('shown', PARKED)] });
    expect(got.lineages).toEqual(['shown']);
    expect(got.said).toContainEqual({ note: 'linked_drill_hidden', lineage: PARKED });
    expect(got.notes).not.toContain('linked_drill_has_no_current_version');
  });

  it('is not a harder option, by a link or by its own next demand level', () => {
    const harderThan = { lineage: 'shown', version: 1, demandLevel: 'A' as const };
    const byLink = list({ harderThan, easierLinks: [link(PARKED, 'shown')] });
    expect(byLink.lineages).toEqual(['shown']);
    expect(byLink.said).toContainEqual({ note: 'linked_drill_hidden', lineage: PARKED });
    expect(byLink.notes).not.toContain('linked_drill_has_no_current_version');
    const byLevel = list({ harderThan: { ...harderThan, lineage: PARKED }, templates: [workout] });
    expect(byLevel.lineages).toEqual([]);
    expect(byLevel.said).toContainEqual({ note: 'next_demand_level_hidden', lineage: PARKED, version: 1, demandLevel: 'B' });
    // With no such level on it, that is what is said: bringing the drill back would add nothing.
    const noLevel = list({ harderThan: { ...harderThan, lineage: PARKED, demandLevel: 'B' } });
    expect(noLevel.lineages).toEqual([]);
    expect(noLevel.said).toContainEqual({ note: 'next_demand_level_not_on_drill', lineage: PARKED, version: 1, demandLevel: 'C' });
    expect(noLevel.notes).not.toContain('next_demand_level_hidden');
  });

  it('brings in no workout through a step on it', () => {
    expect(list({ drills: [HIDDEN], templates: [workout] }).lineages).toEqual([]);
  });

  it('is not offered from earlier work once the gym runs none of it, and the note says hidden', () => {
    const twice = { state: 'read' as const, executions: [...done.executions, ...done.executions] };
    const got = list({ earlierWork: twice });
    expect(got.lineages).toEqual(['shown']);
    expect(got.said).toContainEqual({ note: 'earlier_work_hidden_drill', count: 2 });
    expect(got.notes).not.toContain('earlier_work_no_current_version');
  });

  it('is counted apart from a drill with no current version', () => {
    const gone = { ...drill('gone'), superseded_at: '2026-11-01T00:00:00.000Z' };
    const onGone = { option: { ...done.executions[0].option, lineage: 'gone' }, delivery: 'delivered' as const };
    const got = list({ drills: [HIDDEN, SHOWN, gone], earlierWork: { state: 'read', executions: [...done.executions, onGone] } });
    expect(got.said).toContainEqual({ note: 'earlier_work_hidden_drill', count: 1 });
    expect(got.said).toContainEqual({ note: 'earlier_work_no_current_version', count: 1 });
  });

  it('is offered from earlier work while the gym still runs it, marked hidden', () => {
    const gymDrills = [{ drill_id: 'gym-parked', reference_lineage_id: PARKED, reference_version: 1, active: true, cues: ['made-up cue'] }];
    const got = list({ earlierWork: done, gymDrills });
    expect(got.lineages).toEqual([PARKED, 'shown'].sort());
    expect(got.hidden).toEqual({ [PARKED]: true, shown: false });
    expect(got.notes.filter((note) => note === 'earlier_work_hidden_drill' || note === 'earlier_work_no_current_version')).toEqual([]);
  });

  it('is marked hidden on a workout step, and a shown drill is not', () => {
    const both = { ...workout, items: [...workout.items, { ordinal: 2, drill_id: SHOWN.drill_id, drill_lineage_id: 'shown', free_text_drill: null, scale_level: 'B' as const, contact_level: 'none' }] };
    // Only the workout's steps: the shown drill has no code here, so it is not listed on its own.
    const got = list({ drills: [HIDDEN, { ...SHOWN, skill_id: 'SK-FAKE-02' }], templates: [both], earlierWork: { state: 'read', executions: [
      { option: { kind: 'workout', lineage: 't-parked', version: 1, demandLevel: null }, delivery: 'delivered' },
    ] } });
    expect(got.lineages).toEqual(['t-parked']);
    expect(got.hidden).toEqual({ [PARKED]: true, shown: false });
  });
});

// Only these may ask for a list, or for what becomes of one. A text scan of every non-test source under apps/web, as
// improvementLimits.test.ts does; a caller added later turns this red on purpose.
describe('what in the app calls these modules', () => {
  const WEB_ROOT = path.resolve(__dirname, '../../..');
  const SOURCE = /\.[cm]?[jt]sx?$/;
  const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
  // The module, its loader, the draft writer that calls the loader (slice 12) and the outcomes (slice 13), as a path: the
  // purge's "improvementDrafts" flag is not one.
  const NAMED = /\/improvement(Gather(Loader)?|Drafts|Outcomes|Issue|OptionsAnswer)(\.[cm]?[jt]sx?)?['"`]/;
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

  it('the scan sees each way of naming the files, and not the golden suite', () => {
    for (const text of ["from './improvementGather'", 'from "../pilot/improvementGatherLoader"', "require('./improvementGather.js')",
      'import(`./improvementGatherLoader.ts`)', "from './improvementDrafts'", "from './improvementOutcomes'", "from './improvementIssue'", "from './improvementOptionsAnswer'"]) expect([text, NAMED.test(text)]).toEqual([text, true]);
    expect(NAMED.test("from './improvementGatherGolden'")).toBe(false);
    expect(NAMED.test('is not null as "improvementDrafts",')).toBe(false);
  });

  it('the scan searched the root files and each of app, components, lib and scripts, and skipped the tests', () => {
    expect(['instrumentation.ts', 'next.config.ts', 'src/server/pilot/improvementGather.ts'].filter((file) => !scan.visited.has(file))).toEqual([]);
    expect(['app', 'components', 'lib', 'scripts'].filter((folder) => ![...scan.visited].some((file) => file.startsWith(`${folder}/`)))).toEqual([]);
    expect(scan.visited.has('src/server/pilot/improvementGather.test.ts')).toBe(false);
  });

  it('the same walk finds a file that imports the module: here, with tests let in, this suite and the golden one', () => {
    const withTests = walk('src/server/pilot', { visited: new Set<string>(), found: [] }, true);
    expect(withTests.found).toEqual(expect.arrayContaining(['src/server/pilot/improvementGather.test.ts', 'src/server/pilot/improvementGatherGolden.test.ts']));
  });

  // The loader (PR 2a) reads the module's rows, the draft writer (slice 12) runs the loader, and the outcomes (slice 13) and
  // the issue (slice 14) use the writer's gate. What a coach is answered (slice 15b) is between the writer and its route.
  // Then the two routes that end a list (slice 13d), the one that gives out what was accepted (slice 14b), and what was
  // accepted and is not given out yet (slice 15c-3a). The coach's
  // words for a list (slice 15c-1) take its types and nothing that runs. Any other caller is found here.
  it('no non-test source under apps/web imports any of these modules, but each other, the four routes and the words, which take types only', () => {
    expect([...scan.found].sort()).toEqual(['app/api/pilot/shadow/options/accept/route.ts', 'app/api/pilot/shadow/options/close/route.ts', 'app/api/pilot/shadow/options/issue/route.ts', 'app/api/pilot/shadow/options/route.ts',
      'components/gapOptionsWords.ts', 'src/server/pilot/improvementDrafts.ts', 'src/server/pilot/improvementGatherLoader.ts', 'src/server/pilot/improvementIssue.ts', 'src/server/pilot/improvementOpenChoices.ts',
      'src/server/pilot/improvementOptionsAnswer.ts', 'src/server/pilot/improvementOutcomes.ts']);
    const words = fs.readFileSync(path.join(WEB_ROOT, 'components/gapOptionsWords.ts'), 'utf8').split('\n').filter((line) => line.includes('/server/'));
    expect(words.filter((line) => !line.startsWith('import type {'))).toEqual([]);
    expect(words).toHaveLength(3);
  });
});
