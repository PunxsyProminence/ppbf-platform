import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Lane PL2 (PL2-B; the PL2 finding section 4, test 4; OD-2026-11-29-002 PL2 J3 A; OD-2026-10-02-013 answer 2A):
// no committed file carries the ACSM 2021 minors sentence (D-PK47), the publisher-copyright text that the app's
// minors line beside DOC-154 sheets 3 and 4 puts in PPBF's own words instead.
//
// The sentence itself is never in this repository, so it is held here as hashes only, as
// lib/backbone-export-guards.mjs holds the DOC-136 ids: the sha256 (first 16 hex) of every run of 8 words of
// the frozen sentence (data/spine/spine.json), worked out by App Overwatch on Jason's PC with RUNS_OF below.
// Every committed text file is read the same way; a run of 8 words whose hash is held fails the test and names
// the file. Hashes of 8-word runs cannot be read back into words.

const REPO = path.resolve(__dirname, '../../..');

/** sha256[:16] of each 8-word run of the frozen ACSM minors sentence (App Overwatch, from the frozen spine). */
export const ACSM_MINORS_RUNS: readonly string[] = [];

const RUN = 8;
/** Words: NFKC, lower case, curly quotes made straight, letters and digits with inner apostrophes. */
export function wordsOf(text: string): string[] {
  return text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").match(/[a-z0-9]+(?:'[a-z0-9]+)*/g) ?? [];
}
/** The hash of each run of 8 words (or of all the words, when there are fewer). */
export function runsOf(text: string): string[] {
  const words = wordsOf(text);
  const runs = words.length < RUN ? [words.join(' ')] : words.slice(0, words.length - RUN + 1).map((_, at) => words.slice(at, at + RUN).join(' '));
  return runs.map((run) => createHash('sha256').update(run).digest('hex').slice(0, 16));
}

const TEXT = /\.(csv|md|json|jsonl|ts|tsx|mjs|cjs|js|sql|txt|ya?ml|html|css|bicep|sh|ps1|py)$/i;

describe('held outside text: the ACSM 2021 minors sentence', () => {
  it('is held as 8-word run hashes, from App Overwatch', () => {
    expect(ACSM_MINORS_RUNS.length).toBeGreaterThan(0);
    for (const hash of ACSM_MINORS_RUNS) expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('reads words and runs the way the held hashes were made', () => {
    expect(wordsOf('For Under-18s, don’t “cut”.')).toEqual(['for', 'under', '18s', "don't", 'cut']);
    expect(runsOf('one two three')).toEqual([createHash('sha256').update('one two three').digest('hex').slice(0, 16)]);
    expect(runsOf('a b c d e f g h i')).toHaveLength(2);
  });

  it('is in no committed text file, the app\'s PPBF-worded minors line included', () => {
    const held = new Set(ACSM_MINORS_RUNS);
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((file) => TEXT.test(file));
    expect(files.length).toBeGreaterThan(1000);
    const found = files.filter((file) => {
      const full = path.join(REPO, file);
      return fs.existsSync(full) && runsOf(fs.readFileSync(full, 'utf8')).some((hash) => held.has(hash));
    });
    expect(found).toEqual([]);
  }, 300_000);
});
