/**
 * The rules of improvementGather.ts that the golden vectors cannot show (SHADOW_IMPROVE_DESIGN.md section 5; App
 * Overwatch's GO 8227113102 on #3005): limits first, the design's own words, the words the module never uses, and
 * that nothing in the app calls it yet. improvementGatherGolden.test.ts holds the lists themselves.
 */
import fs from 'node:fs';
import path from 'node:path';

import { GATHER_WORDS, type GatherInput, gatherImprovementOptions, gatherOptionKey, limitsGate } from './improvementGather';
import { checkImprovementLimits } from './improvementLimits';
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

// Slice 11 is unwired: nothing in the app may call it until the slice that shows it. A text scan of every non-test
// source under apps/web, as improvementLimits.test.ts does; a caller added later turns this red on purpose.
describe('nothing in the app calls it yet', () => {
  const WEB_ROOT = path.resolve(__dirname, '../../..');
  const SOURCE = /\.[cm]?[jt]sx?$/;
  const TEST = /\.(test|spec)\.[cm]?[jt]sx?$/;
  // The module, its loader, and the draft writer that calls the loader (slice 12), as a path: the purge's "improvementDrafts"
  // flag is not one.
  const NAMED = /\/improvement(Gather(Loader)?|Drafts)(\.[cm]?[jt]sx?)?['"`]/;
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
      'import(`./improvementGatherLoader.ts`)', "from './improvementDrafts'"]) expect([text, NAMED.test(text)]).toEqual([text, true]);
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

  // A chain with nothing at its end: the loader (PR 2a), which reads the module's rows, and the draft writer (slice 12),
  // which runs the loader. A caller of the loader or of the writer is found here.
  it('no non-test source under apps/web imports the module, its loader or the writer, but the loader and the writer', () => {
    expect(scan.found).toEqual(['src/server/pilot/improvementDrafts.ts', 'src/server/pilot/improvementGatherLoader.ts']);
  });
});
