// Convention gate: the session readers that skip requirePrincipal's
// bootstrap-PIN stop are called only where that stop protects nothing.
//
// WHY THIS EXISTS. requirePrincipal (http.ts) refuses a session whose account
// still owes a PIN change, so an athlete who was handed a starting PIN can
// reach nothing until they choose their own. Two readers deliberately skip
// that stop: requirePrincipalAllowingPinChange, for the PIN-change route, and
// requirePrincipalForSignOut, for the two sign-out routes (a session that owes
// a PIN change must still be able to end itself on a shared gym tablet). Both
// are exported from the same module every route imports its gate from, so the
// only thing keeping them out of a data-serving route was a comment -- and a
// comment on requirePrincipalAllowingPinChange said "only for the PIN change
// route" for months while nothing checked it.
//
// WHAT THIS ASSERTS. Two things, by two different methods, because each has a
// blind spot the other covers:
//
//   1. Per HANDLER, through the same walker the gate-declaration test uses:
//      the set of handlers reaching each exempt reader is EXACTLY the pinned
//      set. Catches a route that starts calling the reader, directly or through
//      a same-file helper. Blind to code outside app/api, and blind to an
//      import alias (`import { x as requirePrincipal }`), because it sees the
//      name at the call site.
//   2. Per FILE, by a plain text scan of every non-test source under apps/web:
//      the files that so much as mention each reader are exactly its
//      definition, its pinned callers, and the files that describe it. Catches
//      a server module (not a route) that imports the reader, which the walker
//      never sees, and catches the alias. Blind to code outside apps/web
//      (packages/, repo scripts/), to a name assembled from strings at run
//      time, and to a symlinked file; and it is a substring match, which is
//      why it is the second check and not the only one.
//
// Two smaller checks close the gaps a reviewer found in the pair above: an
// allowed caller FILE may not grow a handler the walker cannot see (an arrow
// function or a re-export as GET/POST/...), and the gates every other route
// is built on must still derive from requirePrincipal rather than from one of
// the exempt readers (http.ts is an allowed file, so the scan alone would not
// notice that swap).
//
// The review of 4a-2 found three more ways past those pins, each closed below:
// a second wrapper written inside http.ts or auth.ts (both are allowed files,
// and the walker reads only routes), a session gate renamed by an import alias
// in a file the scan allows, and a condition added to the labelling gate's
// PIN stop.
//
// The pins are equalities, not floors. Adding a legitimate caller means
// editing this file, which is the point: a reviewer sees the exemption widen.

import fs from 'node:fs';
import path from 'node:path';

import {
  API_ROOT,
  HTTP_METHODS,
  SESSION_GATES,
  WEB_ROOT,
  blankLiterals,
  calledNames,
  collectFunctionBodies,
  collectRouteFiles,
  reachableNames,
  relative,
  walkApiRoutes,
  type Span,
} from './routeGateWalk';

/**
 * Handlers (route file + method) that may reach each exempt session reader.
 *
 * resolvePrincipal is the raw reader every gate is built on; it applies no
 * stop at all. Its one route caller is the "who am I" endpoint, which exists
 * to answer {authenticated: false} and so cannot throw Unauthorized. It is
 * pinned by handler only: 17 non-test server files mention the name (every
 * gate in http.ts, pageGuard.ts, ...), so a file pin would say nothing.
 */
const EXEMPT_READER_HANDLERS: Record<string, string[]> = {
  requirePrincipalForSignOut: [
    'app/api/pilot/auth/logout-all/route.ts#POST',
    'app/api/pilot/auth/logout/route.ts#POST',
  ],
  requirePrincipalAllowingPinChange: [
    'app/api/pilot/auth/change-pin/route.ts#POST',
  ],
  resolvePrincipal: [
    'app/api/pilot/auth/session/route.ts#POST',
  ],
  // The one gate that admits a labelling session (sign_in_method
  // 'labelling_pin', PUNCH-1 item 4). resolvePrincipal refuses one, so every
  // other gate does; these handlers are the whole list of what a labelling
  // session reaches. auth/logout takes one too (ruling 4a-1-Q A): it only
  // takes access away. PR 4a-2 added the 18 handlers below the mode route's:
  // the whole fetch list of app/teach-shadow/annotation/page.tsx (design
  // comment 7411059591), each still behind requireAnnotator.
  requireLabellingPrincipal: [
    'app/api/pilot/auth/logout/route.ts#POST',
    'app/api/pilot/teach-shadow/labelling-mode/route.ts#GET',
    'app/api/pilot/teach-shadow/labelling-mode/route.ts#PUT',
    'app/api/pilot/teach-shadow/labelling-mode/route.ts#DELETE',
    'app/api/pilot/calibration/projects/route.ts#GET',
    'app/api/pilot/calibration/clips/route.ts#GET',
    'app/api/pilot/calibration/annotation-set/route.ts#GET',
    'app/api/pilot/calibration/annotation-set/route.ts#POST',
    'app/api/pilot/calibration/annotation-set/submit/route.ts#POST',
    'app/api/pilot/calibration/events/route.ts#POST',
    'app/api/pilot/calibration/events/route.ts#PUT',
    'app/api/pilot/calibration/events/route.ts#PATCH',
    'app/api/pilot/calibration/events/route.ts#DELETE',
    'app/api/pilot/calibration/body-points/route.ts#GET',
    'app/api/pilot/calibration/body-points/moments/route.ts#POST',
    'app/api/pilot/calibration/body-points/moments/route.ts#PUT',
    'app/api/pilot/calibration/body-points/moments/route.ts#DELETE',
    'app/api/pilot/calibration/body-points/points/route.ts#PUT',
    'app/api/pilot/calibration/body-points/points/route.ts#DELETE',
    'app/api/pilot/calibration/body-points/stance/route.ts#PUT',
    'app/api/pilot/calibration/body-points/stance/route.ts#DELETE',
    'app/api/pilot/teach-shadow/footage/[videoId]/stream/route.ts#GET',
  ],
};

/**
 * Handlers in a pinned caller file that do NOT reach that file's reader. The
 * export check below allows them by name, and the test after it proves the
 * walker sees each one and that it reaches requirePrincipal instead.
 */
const OTHER_HANDLERS_IN_PINNED_FILES: Record<string, string[]> = {
  // Starting labelling mode needs a full session: a labelling session cannot
  // start another mode or renew its own hour.
  'app/api/pilot/teach-shadow/labelling-mode/route.ts': ['POST'],
  // Making a study and cutting a clip are not labelling: full session only.
  'app/api/pilot/calibration/projects/route.ts': ['POST'],
  'app/api/pilot/calibration/clips/route.ts': ['POST'],
};

/**
 * The gates every other route reaches through. Each must call requirePrincipal
 * and none of the exempt readers; see the "derive from requirePrincipal" test.
 */
const REQUIRE_PRINCIPAL_DERIVED_GATES = [
  'requireMicrosoftAuthenticatedPrincipal',
  'requireMicrosoftOrAttestedLocalPinPrincipal',
  'requireStaffSessionPrincipal',
];

/**
 * Files (relative to apps/web, forward slashes) allowed to contain each
 * reader's name at all, test files excluded. The definition, the callers, and
 * the files whose job is to describe gates. Anything else mentioning the name
 * is either a new caller or a comment that will become one.
 */
const EXEMPT_READER_FILES: Record<string, string[]> = {
  requirePrincipalForSignOut: [
    'src/server/pilot/http.ts',
    'app/api/pilot/auth/logout-all/route.ts',
    'app/api/pilot/auth/logout/route.ts',
    'src/server/pilot/routeGateWalk.ts',
    'src/server/pilot/apiRouteInventory.json',
  ],
  requirePrincipalAllowingPinChange: [
    'src/server/pilot/http.ts',
    'app/api/pilot/auth/change-pin/route.ts',
    'src/server/pilot/routeGateWalk.ts',
    'src/server/pilot/apiRouteInventory.json',
  ],
  requireLabellingPrincipal: [
    'src/server/pilot/http.ts',
    'app/api/pilot/auth/logout/route.ts',
    'app/api/pilot/teach-shadow/labelling-mode/route.ts',
    'app/api/pilot/calibration/projects/route.ts',
    'app/api/pilot/calibration/clips/route.ts',
    'app/api/pilot/calibration/annotation-set/route.ts',
    'app/api/pilot/calibration/annotation-set/submit/route.ts',
    'app/api/pilot/calibration/events/route.ts',
    'app/api/pilot/calibration/body-points/route.ts',
    'app/api/pilot/calibration/body-points/moments/route.ts',
    'app/api/pilot/calibration/body-points/points/route.ts',
    'app/api/pilot/calibration/body-points/stance/route.ts',
    'app/api/pilot/teach-shadow/footage/[videoId]/stream/route.ts',
    'src/server/pilot/routeGateWalk.ts',
    'src/server/pilot/apiRouteInventory.json',
  ],
  // The resolver behind it is not a gate the walker recognises, so it is
  // pinned by file alone: its definition and the one gate built on it.
  resolveLabellingPrincipal: [
    'src/server/pilot/auth.ts',
    'src/server/pilot/http.ts',
  ],
};

// Build output and tool output, none of it source. .next-offline and the
// dot-prefixed skip below cover the offline build; out/ is a static export.
const SKIPPED_DIRECTORIES = new Set([
  'node_modules', '.next', 'out', 'build', 'dist', 'coverage', 'playwright-report', 'test-results', 'page-shots',
]);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.cjs', '.js', '.json']);

function isTestFile(rel: string): boolean {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) || rel.startsWith('e2e/');
}

/** Every non-test source file under apps/web, as a forward-slash relative path. */
function sourceFiles(root: string = WEB_ROOT): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      // isDirectory() is false for the node_modules junction this worktree may
      // carry on Windows, and the name is skipped anyway; both are deliberate.
      if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTENSIONS.has(path.extname(entry.name))) continue;
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (isTestFile(rel)) continue;
      out.push(rel);
    }
  }
  return out.sort();
}

describe('the session readers that skip the bootstrap-PIN stop are called only where it protects nothing', () => {
  const walked = walkApiRoutes(API_ROOT);

  test('the walk still examines the whole tree', () => {
    expect(walked.length).toBeGreaterThan(300);
  });

  for (const [reader, pinned] of Object.entries(EXEMPT_READER_HANDLERS)) {
    test(`${reader} is reached by exactly its pinned handlers`, () => {
      const reaching = walked
        .filter((handler) => handler.sessionGates.includes(reader))
        .map((handler) => handler.id)
        .sort();

      expect(reaching).toEqual([...pinned].sort());
    });
  }

  // A pinned handler that no longer exists would make the equality above
  // fail loudly, but say so by name rather than as a diff of two arrays.
  test('every pinned handler still exists', () => {
    const live = new Set(walked.map((handler) => handler.id));
    const missing = Object.values(EXEMPT_READER_HANDLERS).flat().filter((id) => !live.has(id));
    expect(missing).toEqual([]);
  });

  const files = sourceFiles();

  test('the file scan still examines the whole tree', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain('src/server/pilot/http.ts');
    expect(files).toContain('app/api/pilot/auth/logout/route.ts');
  });

  for (const [reader, allowed] of Object.entries(EXEMPT_READER_FILES)) {
    test(`${reader} is named only in its definition, its pinned callers and the gate inventories`, () => {
      const mentioning = files
        .filter((rel) => fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8').includes(reader))
        .sort();

      expect(mentioning).toEqual([...allowed].sort());
    });
  }

  // The two pins must agree with each other: every handler pinned above lives
  // in a file allowed below (for the readers that carry a file pin).
  // Otherwise one list could be edited without the other and the suite would
  // still be green on one of them.
  test('every pinned handler is in a file the scan allows', () => {
    for (const [reader, handlers] of Object.entries(EXEMPT_READER_HANDLERS)) {
      if (!(reader in EXEMPT_READER_FILES)) continue;
      const allowed = new Set(EXEMPT_READER_FILES[reader]);
      for (const id of handlers) {
        expect(allowed.has(id.split('#')[0])).toBe(true);
      }
    }
  });

  // The walker finds `export (async) function METHOD(` and nothing else. An
  // allowed caller file could grow `export const GET = async (req) => ...` or
  // `export { helper as GET }` and the handler pin would never see it, while
  // the file pin permits the whole file. So in each allowed file the exported
  // HTTP methods, found by every spelling, must be exactly the pinned ones.
  test('an allowed caller file exports exactly its pinned handlers, by any spelling', () => {
    const methods = HTTP_METHODS.join('|');
    const declared = new RegExp(`export\\s+(?:const|let|var|async\\s+function|function)\\s+(${methods})\\b`, 'g');
    const reExported = new RegExp(`export\\s*\\{([^}]*)\\}`, 'g');

    for (const [reader, handlers] of Object.entries(EXEMPT_READER_HANDLERS)) {
      const byFile = new Map<string, Set<string>>();
      for (const id of handlers) {
        const [file, method] = id.split('#');
        if (!byFile.has(file)) byFile.set(file, new Set());
        byFile.get(file)!.add(method);
      }
      for (const [file, pinnedMethods] of byFile) {
        const source = blankLiterals(fs.readFileSync(path.join(WEB_ROOT, file), 'utf8'));
        const exported = new Set<string>();
        for (const match of source.matchAll(declared)) exported.add(match[1]);
        for (const match of source.matchAll(reExported)) {
          for (const piece of match[1].split(',')) {
            const name = piece.trim().split(/\s+as\s+/).pop() ?? '';
            if (new RegExp(`^(${methods})$`).test(name)) exported.add(name);
          }
        }
        const allowed = [...pinnedMethods, ...(OTHER_HANDLERS_IN_PINNED_FILES[file] ?? [])];
        expect({ reader, file, exported: [...exported].sort() })
          .toEqual({ reader, file, exported: allowed.sort() });
      }
    }
  });

  test('each other handler in a pinned file is walked and reaches requirePrincipal, not an exempt reader', () => {
    const exempt = new Set(Object.keys(EXEMPT_READER_HANDLERS));
    const others = Object.entries(OTHER_HANDLERS_IN_PINNED_FILES)
      .flatMap(([file, list]) => list.map((method) => `${file}#${method}`));
    expect(others.length).toBeGreaterThan(0);
    for (const id of others) {
      const handler = walked.find((h) => h.id === id);
      expect({ id, gates: handler?.sessionGates })
        .toEqual({ id, gates: ['requirePrincipal'] });
      expect([...(handler?.sessionGates ?? [])].filter((gate) => exempt.has(gate))).toEqual([]);
    }
  });

  // The labelling gate admits a session every other gate refuses, so it must
  // be built on the labelling resolver and keep the PIN stop, and no other
  // function in http.ts may reach that resolver: one swapped call would open
  // every route on that gate to a labelling session.
  test('only requireLabellingPrincipal reads the labelling resolver, and it keeps the PIN stop', () => {
    const source = blankLiterals(fs.readFileSync(path.join(WEB_ROOT, 'src/server/pilot/http.ts'), 'utf8'));
    const bodies = collectFunctionBodies(source);
    const callers = [...bodies.entries()]
      .filter(([, span]) => calledNames(source, span).includes('resolveLabellingPrincipal'))
      .map(([name]) => name);
    expect(callers).toEqual(['requireLabellingPrincipal']);

    const body = bodies.get('requireLabellingPrincipal');
    expect(body).toBeDefined();
    const calls = calledNames(source, body!);
    expect(calls.filter((name) => name === 'requirePrincipal' || name in EXEMPT_READER_HANDLERS)).toEqual([]);
    expect(source.slice(...body!)).toContain('mustChangePin');
  });

  // The labelling admission itself is readSession(request, true) in auth.ts.
  // A third caller there would let a labelling session through a resolver no
  // pin above names, with every other check still green (review of 4a-1, B1).
  test('inside auth.ts only resolvePrincipal and resolveLabellingPrincipal call readSession', () => {
    const source = blankLiterals(fs.readFileSync(path.join(WEB_ROOT, 'src/server/pilot/auth.ts'), 'utf8'));
    const bodies = collectFunctionBodies(source);
    const callers = [...bodies.entries()]
      .filter(([, span]) => calledNames(source, span).includes('readSession'))
      .map(([name]) => name)
      .sort();
    expect(callers).toEqual(['resolveLabellingPrincipal', 'resolvePrincipal']);
    expect(source.slice(...bodies.get('resolvePrincipal')!)).toContain('readSession(request, false, withOwnName)');
  });

  // The two tests above read DIRECT calls. A second wrapper inside http.ts or
  // auth.ts, say requirePrincipal re-pointed at requireLabellingPrincipal, or a
  // new helper returning it, would open every route on it with each pin above
  // still green: both files may name the gate, and the walker reads only
  // routes (review of 4a-2, A1 and B4). So follow calls through each file's
  // own functions, as the walker follows a handler's helpers, and count the
  // bare names, which also catches a function passed by value.
  function definitionFile(file: string): { raw: string; source: string; bodies: Map<string, Span> } {
    const raw = fs.readFileSync(path.join(WEB_ROOT, file), 'utf8');
    const source = blankLiterals(raw);
    return { raw, source, bodies: collectFunctionBodies(source) };
  }

  function reachersOf(file: string, target: string): string[] {
    const { source, bodies } = definitionFile(file);
    return [...bodies.entries()]
      .filter(([name, span]) => name !== target && reachableNames(source, bodies, span).reached.has(target))
      .map(([name]) => name)
      .sort();
  }

  function mentionsOf(file: string, name: string): number {
    return [...definitionFile(file).source.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].length;
  }

  test('inside http.ts only requireLabellingPrincipal reaches the labelling resolver, and nothing there uses that gate', () => {
    const file = 'src/server/pilot/http.ts';
    expect(reachersOf(file, 'resolveLabellingPrincipal')).toEqual(['requireLabellingPrincipal']);
    expect(reachersOf(file, 'requireLabellingPrincipal')).toEqual([]);
    // The resolver: its import and the gate's one call. The gate: its definition.
    expect(mentionsOf(file, 'resolveLabellingPrincipal')).toBe(2);
    expect(mentionsOf(file, 'requireLabellingPrincipal')).toBe(1);
  });

  test('inside auth.ts nothing reaches resolveLabellingPrincipal, and only it reads a session with labelling admitted', () => {
    const file = 'src/server/pilot/auth.ts';
    const { source, bodies } = definitionFile(file);
    expect(reachersOf(file, 'resolveLabellingPrincipal')).toEqual([]);
    expect(mentionsOf(file, 'resolveLabellingPrincipal')).toBe(1);

    // Each function whose reachable code calls readSession with anything but
    // `request, false`, alone or with `withOwnName` after it. That third
    // argument only adds the signed-in person's own name columns to the same
    // lookup; it admits nothing. The second stays the literal `false`.
    const admitting = [...bodies.entries()]
      .filter(([, span]) => reachableNames(source, bodies, span).spans.some(([start, end]) =>
        [...source.slice(start, end).matchAll(/\breadSession\s*\(([^)]*)\)/g)]
          .some((call) => !/^request, false(, withOwnName)?$/.test(call[1].replace(/\s+/g, ' ').trim()))))
      .map(([name]) => name);
    expect(admitting).toEqual(['resolveLabellingPrincipal']);
    expect(source.slice(...bodies.get('resolveLabellingPrincipal')!)).toContain('readSession(request, true)');
    // Its definition and the two resolvers' calls: never passed by value.
    expect(mentionsOf(file, 'readSession')).toBe(3);
  });

  // After 4a-2 this stop is all that keeps a full session that owes a PIN
  // change off the labelling page's 18 handlers, which requirePrincipal used
  // to refuse (review of 4a-2, B1). A condition added to it, or a return above
  // it, would leave the substring check above green, so the gate's body is
  // pinned whole, whitespace aside. The route tests prove the same stop by
  // behaviour.
  test('requireLabellingPrincipal is the resolver, the 401, an unconditional PIN stop and the return, nothing else', () => {
    const { raw, bodies } = definitionFile('src/server/pilot/http.ts');
    const body = raw.slice(...bodies.get('requireLabellingPrincipal')!).replace(/\s+/g, ' ');
    expect(body).toBe(
      '{ const principal = await resolveLabellingPrincipal(request); '
      + "if (!principal) { throw new Error('Unauthorized'); } "
      + 'if (principal.mustChangePin === true) { '
      + "throw new Error('Forbidden: PIN change required before using this account'); } "
      + 'return principal; }',
    );
  });

  // The walker reads the name at the call site, and the file scan allows the
  // labelling gate's name in projects/route.ts and clips/route.ts, whose POST
  // must stay full-session only. `import { requireLabellingPrincipal as
  // requirePrincipal }` there would hand POST the labelling session with every
  // pin above green (review of 4a-2, B3). So no route file renames a session
  // gate or reader, in either direction, by import, re-export or destructuring.
  test('no route file renames a session gate or reader', () => {
    const names = new Set([
      ...SESSION_GATES,
      ...Object.keys(EXEMPT_READER_HANDLERS),
      ...Object.keys(EXEMPT_READER_FILES),
    ]);
    const importOrExport = /\b(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}/g;
    const destructured = new RegExp(`[{,]\\s*(?:${[...names].join('|')})\\s*:\\s*[A-Za-z_$]`, 'g');
    const routeFiles = collectRouteFiles(path.join(WEB_ROOT, 'app'));
    expect(routeFiles.length).toBeGreaterThan(200);

    const renames: string[] = [];
    for (const full of routeFiles) {
      const source = blankLiterals(fs.readFileSync(full, 'utf8'));
      for (const match of source.matchAll(importOrExport)) {
        for (const piece of match[1].split(',')) {
          const sides = piece.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
          if (sides.length === 2 && (names.has(sides[0]) || names.has(sides[1]))) {
            renames.push(`${relative(full)}: ${piece.trim()}`);
          }
        }
      }
      for (const match of source.matchAll(destructured)) renames.push(`${relative(full)}: ${match[0]}`);
    }
    expect(renames).toEqual([]);
  });

  // http.ts is an allowed file, so the scan would not notice one of the gates
  // every other route is built on being re-pointed at an exempt reader -- and
  // every route using that gate would lose the PIN stop at once. Read http.ts
  // the way the walker reads a route: each derived gate's body must call
  // requirePrincipal and none of the exempt readers.
  test('the gates every other route is built on still derive from requirePrincipal', () => {
    const source = blankLiterals(fs.readFileSync(path.join(WEB_ROOT, 'src/server/pilot/http.ts'), 'utf8'));
    const bodies = collectFunctionBodies(source);
    const exempt = new Set(Object.keys(EXEMPT_READER_HANDLERS));

    for (const gate of REQUIRE_PRINCIPAL_DERIVED_GATES) {
      const body = bodies.get(gate);
      expect({ gate, defined: body !== undefined }).toEqual({ gate, defined: true });
      const calls = new Set(calledNames(source, body!));
      expect({ gate, callsRequirePrincipal: calls.has('requirePrincipal') })
        .toEqual({ gate, callsRequirePrincipal: true });
      expect({ gate, callsExemptReader: [...calls].filter((name) => exempt.has(name)) })
        .toEqual({ gate, callsExemptReader: [] });
    }

    // And requirePrincipal itself still applies the stop: its body reaches the
    // flag by name. A rename of the field would fail here on purpose.
    const requirePrincipalBody = bodies.get('requirePrincipal');
    expect(requirePrincipalBody).toBeDefined();
    expect(source.slice(...requirePrincipalBody!)).toContain('mustChangePin');
  });

  // If a reader were added to http.ts and to SESSION_GATES without a pin here,
  // it would pass the gate-declaration test silently; this says the recogniser
  // set, as handlers actually reach it, and the pins above name the same
  // exemptions.
  test('every session gate a handler reaches is either requirePrincipal-derived or pinned here', () => {
    const recognised = new Set(walked.flatMap((handler) => handler.sessionGates));
    const derivedFromRequirePrincipal = new Set(['requirePrincipal', ...REQUIRE_PRINCIPAL_DERIVED_GATES]);
    const pinned = new Set(Object.keys(EXEMPT_READER_HANDLERS));

    const unaccounted = [...recognised].filter(
      (gate) => !derivedFromRequirePrincipal.has(gate) && !pinned.has(gate),
    );
    expect(unaccounted).toEqual([]);
  });
});
