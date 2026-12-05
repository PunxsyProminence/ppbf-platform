// Convention gate: only two pages draw for a labelling session (PUNCH-1 4b;
// OVERWATCH 4b-Q1 A, 7431777214 on #2390, condition 1: "Only the annotation
// page and the new labelling page admit a labelling session. pageGuard.ts,
// /auth/session and every other page gate stay as they are. Pin that with a
// convention test that fails if any other page reads labelling-mode as
// admission.").
//
// WHAT IT ASSERTS, by a plain text scan of every non-test source under
// apps/web (the method signOutGate.convention.test.ts uses for its per-file
// half; same blind spots: code outside apps/web, a name assembled at run time,
// and it is a substring match):
//   1. The browser reaches /api/pilot/teach-shadow/labelling-mode through one
//      module, labellingModeClient.ts. No page or component calls it itself.
//   2. readLabellingMode, the one read that says "this device is labelling",
//      is named only by that module and by LabellingSessionGate.
//   3. LabellingSessionGate is named only by itself and the two pages.
//   4. The client module is named only by the gate, the start panel and the
//      two pages. The start panel POSTs to start a mode and reads nothing.
//   5. The server page gate, /auth/session, RoleSessionGate and the session
//      store say nothing about labelling: every other page's gate is the
//      unchanged one that refuses a labelling session.
// The server refuses a labelling session everywhere but its 18 handlers
// (signOutGate.convention.test.ts); this file is about what is DRAWN.

import fs from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve(__dirname, '..');

const SKIPPED_DIRECTORIES = new Set([
  'node_modules', '.next', 'out', 'build', 'dist', 'coverage', 'playwright-report', 'test-results', 'page-shots',
]);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.cjs', '.js', '.json']);

function isTestFile(rel: string): boolean {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) || rel.startsWith('e2e/');
}

function sourceFiles(): string[] {
  const out: string[] = [];
  const stack = [WEB_ROOT];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !SOURCE_EXTENSIONS.has(path.extname(entry.name))) continue;
      const rel = path.relative(WEB_ROOT, full).split(path.sep).join('/');
      if (!isTestFile(rel)) out.push(rel);
    }
  }
  return out.sort();
}

const FILES = sourceFiles();
const TEXT = new Map(FILES.map((rel) => [rel, fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8')]));

function filesMentioning(pattern: RegExp, within: (rel: string) => boolean = () => true): string[] {
  return FILES.filter((rel) => within(rel) && pattern.test(TEXT.get(rel) ?? '')).sort();
}

/** Browser code: the pages, components and shared client code; not the API routes, server modules or scripts. */
function isBrowserSide(rel: string): boolean {
  if (rel.startsWith('app/')) return !rel.startsWith('app/api/');
  if (rel.startsWith('src/')) return !rel.startsWith('src/server/');
  return rel.startsWith('components/') || rel.startsWith('lib/') || rel.startsWith('hooks/');
}

const ANNOTATION_PAGE = 'app/teach-shadow/annotation/page.tsx';
const LABELLING_PAGE = 'app/teach-shadow/labelling/page.tsx';
const CLIENT = 'components/labellingModeClient.ts';
const GATE = 'components/LabellingSessionGate.tsx';
const START_PANEL = 'components/StartLabellingModePanel.tsx';

describe('only the annotation page and the labelling page draw for a labelling session', () => {
  test('the scan still sees the whole tree', () => {
    expect(FILES.length).toBeGreaterThan(1000);
    expect(FILES).toEqual(expect.arrayContaining([ANNOTATION_PAGE, LABELLING_PAGE, CLIENT, GATE, START_PANEL]));
  });

  test('browser code reaches the labelling-mode route through one module', () => {
    expect(filesMentioning(/teach-shadow\/labelling-mode/i, isBrowserSide)).toEqual([CLIENT]);
  });

  test('the read that says "this device is labelling" is used by the gate alone', () => {
    expect(filesMentioning(/readLabellingMode/)).toEqual([GATE, CLIENT].sort());
  });

  test('the labelling gate is used by exactly the two pages', () => {
    expect(filesMentioning(/LabellingSessionGate/)).toEqual([ANNOTATION_PAGE, GATE, LABELLING_PAGE].sort());
  });

  test('the labelling-mode client is used by exactly the gate, the start panel and the two pages', () => {
    expect(filesMentioning(/labellingModeClient/)).toEqual([ANNOTATION_PAGE, GATE, LABELLING_PAGE, START_PANEL].sort());
  });

  test('the ordinary page gates and the session check are unchanged: none of them knows a labelling session', () => {
    for (const rel of [
      'src/server/pilot/pageGuard.ts',
      'app/api/pilot/auth/session/route.ts',
      'components/RoleSessionGate.tsx',
      'components/RoleStandaloneView.tsx',
      'components/roleSession.ts',
      'components/usePilotSession.ts',
    ]) {
      expect(TEXT.has(rel)).toBe(true);
      expect({ rel, mentions: /labell?ing|LabellingPrincipal/i.test(TEXT.get(rel) ?? '') }).toEqual({ rel, mentions: false });
    }
  });
});
