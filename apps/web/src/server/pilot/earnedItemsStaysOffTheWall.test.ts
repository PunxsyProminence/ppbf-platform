// An athlete's earned page never reaches the gym TV, the wall or the Wall of
// Names (lane FLOORCARD, FC-1a; OD-2026-10-07-008 ruling 1 keeps the paired TV
// to initials and session milestones, and the signed-out wall to classes and a
// head count). Nor does an adult's own card (FC-3a, adultEarnedItems.ts; plan
// section 4: nothing from an adult's card goes to the TV, the wall or a
// signed-out page), which for a parent carries their children's names.
//
// HOW. Starting from every TV and wall entry point, this follows the local
// import graph (relative and "@/" specifiers, to any depth) and fails if it
// reaches the earned read or its route. A tripwire on the code's shape, not a
// runtime proof: it says the TV cannot call this read because nothing it loads
// imports it. Seen red: adding `import './earnedItems';`, or the
// `@/server/pilot/earnedItems` form, to wallDisplayDb.ts fails "no TV or wall
// entry point loads the earned read".

import fs from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve(__dirname, '../../..');

const ENTRY_POINTS = [
  'app/api/pilot/tv/session/route.ts',
  'app/api/pilot/tv/pair/route.ts',
  'app/api/pilot/wall/route.ts',
  'app/api/pilot/wall-of-names/route.ts',
  'app/wall/page.tsx',
  'app/wall/layout.tsx',
  'app/names/page.tsx',
];

const FORBIDDEN = [
  path.join(WEB_ROOT, 'src/server/pilot/earnedItems.ts'),
  path.join(WEB_ROOT, 'src/server/pilot/adultEarnedItems.ts'),
  path.join(WEB_ROOT, 'app/api/pilot/earned') + path.sep,
];

const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.jsx'];
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

// "@/x" resolves against ./src/x before ./x, as tsconfig.json "paths" and
// jest.config.js moduleNameMapper both do; "@/server/pilot/earnedItems" is a
// working import of the read and must be followed.
function resolveLocal(fromFile: string, specifier: string): string | null {
  let bases: string[];
  if (specifier.startsWith('@/')) {
    bases = [path.join(WEB_ROOT, 'src', specifier.slice(2)), path.join(WEB_ROOT, specifier.slice(2))];
  } else if (specifier.startsWith('.')) {
    bases = [path.resolve(path.dirname(fromFile), specifier)];
  } else {
    return null;
  }

  for (const base of bases) {
    const candidates = [base, ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => path.join(base, 'index' + ext))];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

function reachableFrom(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = entries.map((entry) => path.join(WEB_ROOT, entry));
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!EXTENSIONS.some((ext) => file.endsWith(ext))) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(SPECIFIER)) {
      const resolved = resolveLocal(file, match[1]);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

describe('the earned read stays off the gym TV and the wall', () => {
  test('every entry point exists (a renamed route would make this test vacuous)', () => {
    for (const entry of ENTRY_POINTS) {
      expect(fs.existsSync(path.join(WEB_ROOT, entry))).toBe(true);
    }
  });

  test('the walk follows imports at all (it reaches the TV board read)', () => {
    const reached = reachableFrom(ENTRY_POINTS);
    expect(reached.has(path.join(WEB_ROOT, 'src/server/pilot/wallDisplayDb.ts'))).toBe(true);
  });

  test('every import form of the read resolves to it, so none can slip past the walk', () => {
    const from = path.join(WEB_ROOT, 'src/server/pilot/wallDisplayDb.ts');
    const read = path.join(WEB_ROOT, 'src/server/pilot/earnedItems.ts');
    expect(resolveLocal(from, './earnedItems')).toBe(read);
    expect(resolveLocal(from, '@/src/server/pilot/earnedItems')).toBe(read);
    expect(resolveLocal(from, '@/server/pilot/earnedItems')).toBe(read);
    expect(resolveLocal(from, '@/server/pilot/noSuchModule')).toBeNull();
  });

  test('no TV or wall entry point loads the earned read', () => {
    const reached = [...reachableFrom(ENTRY_POINTS)];
    const offenders = reached.filter((file) =>
      FORBIDDEN.some((forbidden) => (forbidden.endsWith(path.sep) ? file.startsWith(forbidden) : file === forbidden)),
    );
    expect(offenders.map((file) => path.relative(WEB_ROOT, file))).toEqual([]);
  });

  test('no TV or wall entry point names the confirmed-membership read', () => {
    const reached = [...reachableFrom(ENTRY_POINTS)];
    const offenders = reached.filter(
      (file) =>
        !file.endsWith(path.join('src', 'server', 'pilot', 'onePercentClub.ts'))
        && fs.readFileSync(file, 'utf8').includes('listConfirmedMembershipsForAthlete'),
    );
    expect(offenders.map((file) => path.relative(WEB_ROOT, file))).toEqual([]);
  });
});
