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
// the frozen sentence (data/spine/spine.json), worked out by App Overwatch on Jason's PC with the one-liner on
// #2290 (the same steps as wordsOf and runsOf below). Every tracked file that is not binary is read the same way,
// after its escapes are decoded (decodedText); a run of 8 words whose hash is held fails the test and names the
// file. The list does not hold the sentence, though anyone who has the paper can check a run against it.
// It checks the files as they are now, not git history. A short paraphrase shares no 8-word run with the
// sentence, so a paraphrase's closeness is a reviewer's call, not this guard's.

const REPO = path.resolve(__dirname, '../../..');

/**
 * sha256[:16] of each 8-word run of the frozen ACSM minors sentence: 17 runs, worked out by App Overwatch on
 * Jason's PC from Backbone data/spine/spine.json (the ACSM-MINORS text, EXT-ACSM-2021 Table 6) with the one-liner
 * on #2290, and posted there 2026-11-30 (Q-PL2-B1 A).
 */
export const ACSM_MINORS_RUNS: readonly string[] = [
  '5bef3cae2cefdcfe', 'ce6818b11c3bbd7d', 'dc48bcf414ef6f32', '12618eb943408b62', '9bb9c2d4c1c29189', '9a13fa9422fca962',
  '0641bd3a75c58198', 'f50d4c343e9260a2', '933316cca151229e', 'e52867ca66bc8414', '4f2df302ffe923e6', 'd527efac9064b354',
  'bd5ff4b17e38c4e7', 'cb6aa5e7e960070b', 'c345feae76d9f787', '516c0794bb32975b', '61474f3cf90e6f16',
];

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

/**
 * File text as words would be read from it: JSON / JS string escapes (\\n, \\t, \\uXXXX) and the usual HTML
 * entities decoded, soft hyphens and zero-width characters dropped, and other apostrophe marks made straight.
 */
export function decodedText(text: string): string {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[nrt]/g, ' ')
    .replace(/&(rsquo|lsquo|apos|#39|#x27);/gi, "'")
    .replace(/&(nbsp|#160);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/[\u02BC\u2032`]/g, "'");
}

/** Binary when its first 8 KB holds a NUL byte (as git decides). */
const isBinary = (bytes: Buffer) => bytes.subarray(0, 8192).includes(0);

describe('held outside text: the ACSM 2021 minors sentence', () => {
  it('is held as 8-word run hashes, from App Overwatch', () => {
    // 17 runs: the sentence has 24 words, so a run of 8 words covers every part of it.
    expect(ACSM_MINORS_RUNS).toHaveLength(17);
    expect(new Set(ACSM_MINORS_RUNS).size).toBe(17);
    for (const hash of ACSM_MINORS_RUNS) expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('reads words and runs the way the held hashes were made, and reads escaped file text as plain words', () => {
    expect(wordsOf('For Under-18s, don’t “cut”.')).toEqual(['for', 'under', '18s', "don't", 'cut']);
    expect(wordsOf(decodedText('one\\ntwo don\\u2019t thr\u00ADee four&rsquo;s'))).toEqual(['one', 'two', "don't", 'three', "four's"]);
    expect(runsOf('one two three')).toEqual([createHash('sha256').update('one two three').digest('hex').slice(0, 16)]);
    expect(runsOf('a b c d e f g h i')).toHaveLength(2);
  });

  it('is in no tracked file that is not binary', () => {
    const held = new Set(ACSM_MINORS_RUNS);
    expect(held.size).toBeGreaterThan(0); // never a pass over an empty list
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
    expect(files.length).toBeGreaterThan(1000);
    const found = files.filter((file) => {
      const full = path.join(REPO, file);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
      const bytes = fs.readFileSync(full);
      return !isBinary(bytes) && runsOf(decodedText(bytes.toString('utf8'))).some((hash) => held.has(hash));
    });
    expect(found).toEqual([]);
  }, 300_000);
});
