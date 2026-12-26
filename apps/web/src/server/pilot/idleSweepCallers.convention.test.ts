// SWEEP-RACE-1 (Overwatch 8093955153): the writers that hold a live session's row while they save
// never reach the idle sweep.
//
// sessionScriptRuns.ts closeIdleSessionRuns runs on its own connection and waits for each run it may
// close. Called from inside a save that holds the run, it would wait for the save while the save
// waits for it: two connections, so PostgreSQL sees no deadlock and neither ends. sessionScriptRuns.ts
// holds the sweep, and every other sweeping reader (gymTvs.ts, onTheFloor.ts) imports it from there, so a writer that cannot reach it by any chain of imports cannot call a sweeping reader.
//
// WHAT IT IS AND IS NOT. A source check of import text, types included. A module name assembled at
// run time is not caught, nor is a sweeping function handed in by a caller.

import fs from 'node:fs';
import path from 'node:path';

const WEB_DIR = path.resolve(__dirname, '../../..');
const SWEEPER = 'src/server/pilot/sessionScriptRuns.ts';
const relative = (file: string) => path.relative(WEB_DIR, file).split(path.sep).join('/');

/** A module name as written, resolved to a file of this app; null for a package. */
function resolved(from: string, name: string): string | null {
  const base = name.startsWith('.') ? path.resolve(path.dirname(from), name)
    : name.startsWith('@/') ? path.join(WEB_DIR, name.slice(2)) : null;
  if (!base) return null;
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((end) => base + end)
    .find((file) => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
}

/** Every file a file reaches: import, re-export, import() and require. */
function reaches(start: string): Set<string> {
  const seen = new Set<string>();
  const next = [path.join(WEB_DIR, start)];
  while (next.length > 0) {
    const file = next.pop()!;
    if (seen.has(relative(file))) continue;
    seen.add(relative(file));
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"]([^'"]+)['"]/g)) {
      const found = resolved(file, name);
      if (found) next.push(found);
    }
  }
  return seen;
}

describe('a save that holds a live session never reaches the idle sweep', () => {
  it('the walk sees an import chain (it has not gone blind)', () => {
    expect(reaches('src/server/pilot/gymTvs.ts')).toContain(SWEEPER);
    expect(reaches('src/server/pilot/onTheFloor.ts')).toContain(SWEEPER);
    expect(reaches('src/server/pilot/behaviourSampleWindows.ts')).toContain('src/server/pilot/behaviourObservations.ts');
  });

  it.each(['behaviourObservations', 'behaviourSampleWindows', 'interventionExecutions'])('%s.ts', (writer) => {
    expect(reaches(`src/server/pilot/${writer}.ts`)).not.toContain(SWEEPER);
  });
});
