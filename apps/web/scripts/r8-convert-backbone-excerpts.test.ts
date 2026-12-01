// R8-3: the Backbone quote converter, on the backbone-mini fixture (invented
// text only; the real Backbone is on Jason's PC). Proves: the frozen-manifest
// pin and per-file hash; every crosswalk row resolves to a string of its hash
// and length, or the run stops; ACSM's record key maps to the registered ACSM
// source; an exact duplicate on one source is written once; a catalog passage
// with no location is held out and a record passage takes the fixed locator;
// the length is counted in code points, as table 3 counted it; --picks for a
// source over the 20-excerpt budget, and the 30,000-character budget; each file
// passes the loader's own parseExcerptFile, or the run stops; output inside the
// repository or any git checkout is refused, through symlinks too; and neither
// the printed lines nor any refusal carries passage text.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isInvalid, MAX_TEXT_LENGTH, parseExcerptFile } from '../src/server/pilot/licensedExcerptLoader';
import { registrationSourceId } from '../src/server/pilot/libraryR8Registration';
import { MAX_EXCERPT_CHARACTERS_PER_NON_OWNED_SOURCE, MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE } from '../src/server/pilot/shadowLibrary';
import {
  CROSSWALK_SHA256_16,
  ConvertError,
  FREEZE_MANIFEST_SHA256_16,
  type LibrarySource,
  RECORD_LOCATOR,
  checkOutput,
  convertBackboneExcerpts,
  describeResult,
  loadLibrarySources,
  resolvePointer,
  writeOutput,
} from './r8-convert-backbone-excerpts';

const FIXTURE = path.join(__dirname, '__fixtures__/backbone-mini');
const CROSSWALK = path.join(FIXTURE, 'r8-passage-crosswalk.csv');
const REPO_ROOT = path.resolve(__dirname, '../../..');
const sha16 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
const PINS = { manifest: sha16(path.join(FIXTURE, 'FREEZE_MANIFEST.json')), crosswalk: sha16(CROSSWALK) };
const FIXTURE_TEXTS = ['QUOTED-EXCERPT-TEXT', 'NESTED-EXCERPT-TEXT', 'R8-FIXTURE-RECORD-TEXT-ONE', 'R8-FIXTURE-RECORD-TEXT-TWO'];

/** Runs `run`, requires a ConvertError, and requires its message to carry no fixture passage text. */
function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvertError);
    const message = (error as Error).message;
    for (const text of [...FIXTURE_TEXTS, 'R8-FIXTURE-']) expect(message).not.toContain(text);
    return message;
  }
  throw new Error('expected the run to stop');
}

const textHash = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

/**
 * A one-file Backbone in `dir`: data/mini.json's record evidence holds `quotes`,
 * each a crosswalk row on src_bbbbbbbbbbbbbbbb whose chars is `chars(quote)`
 * (code points by default, as table 3). `fileText` replaces the file's bytes.
 */
function miniBackbone(dir: string, quotes: string[], options: { chars?: (quote: string) => number; fileText?: string } = {}) {
  const chars = options.chars ?? ((quote: string) => Array.from(quote).length);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const file = path.join(dir, 'data/mini.json');
  fs.writeFileSync(file, options.fileText ?? JSON.stringify({ record: { evidence: quotes.map((quote) => ({ doi: '10.0000/fix.b', quote })) } }));
  fs.writeFileSync(path.join(dir, 'FREEZE_MANIFEST.json'), JSON.stringify({ files: [{ path: 'data/mini.json', sha256_16: sha16(file) }] }));
  const header = fs.readFileSync(CROSSWALK, 'utf8').split('\n')[0];
  const rows = quotes.map((quote, i) => `P${100 + i},record,doi:10.0000/fix.b,,,data/mini.json,/record/evidence/${i},1,1,${textHash(quote)},${chars(quote)},src_bbbbbbbbbbbbbbbb,fixture,unknown,no`);
  const crosswalk = path.join(dir, 'crosswalk.csv');
  fs.writeFileSync(crosswalk, `${[header, ...rows].join('\n')}\n`);
  const pins = { manifest: sha16(path.join(dir, 'FREEZE_MANIFEST.json')), crosswalk: sha16(crosswalk) };
  return (picks: Record<string, string[]> = {}, rights = 'unknown') => convertBackboneExcerpts({ backboneDir: dir, crosswalkFile: crosswalk, sources: sources(rights), picks, pins });
}

function inTmp(prefix: string, body: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ACSM_ID = registrationSourceId('EXT-ACSM-2021');
const ACSM_DOI = 'doi:10.1249/jsr.0000000000000831';
function sources(rights = 'unknown') {
  const make = (sourceId: string, title: string, doi = '', pmid = '', reference: string | null = null): LibrarySource => ({ sourceId, title, doi, pmid, rights, reference });
  return {
    bySeedId: new Map([
      ['src_aaaaaaaaaaaaaaaa', make('src_aaaaaaaaaaaaaaaa', 'Fixture source A', '10.0000/fix.a')],
      ['src_bbbbbbbbbbbbbbbb', make('src_bbbbbbbbbbbbbbbb', 'Fixture source B', '', '12345')],
    ]),
    byRegistrationKey: new Map([['EXT-ACSM-2021', make(ACSM_ID, 'Fixture ACSM', '10.1249/jsr.0000000000000831', '33790193', ACSM_DOI)]]),
  };
}
const convert = (overrides: Partial<Parameters<typeof convertBackboneExcerpts>[0]> = {}) => convertBackboneExcerpts({
  backboneDir: FIXTURE, crosswalkFile: CROSSWALK, sources: sources(), picks: {}, pins: PINS, ...overrides,
});

describe('the converter on backbone-mini', () => {
  test('groups by Library source, writes a duplicate once, holds out a catalog passage with no location', () => {
    const result = convert();
    expect(result.rows).toBe(5);
    expect(result.duplicates).toBe(1);
    expect(result.heldOut).toEqual([{ passageId: 'P001', hash: expect.stringMatching(/^[0-9a-f]{16}$/), reason: 'no location on its catalog entry' }]);
    expect(result.files.map((file) => [file.name, file.content.excerpts.map((excerpt) => excerpt.locator)])).toEqual([
      ['src_aaaaaaaaaaaaaaaa.json', ['Table 1']],
      ['src_bbbbbbbbbbbbbbbb.json', [RECORD_LOCATOR]],
      [`${ACSM_ID}.json`, [RECORD_LOCATOR]],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    // A registered source names its publication, not its fixed id: on a shelf that
    // already held the paper, the id is another one (R8-5). The file keeps the fixed id's name.
    const acsm = result.files.find((file) => file.name === `${ACSM_ID}.json`)!;
    expect(acsm.content.source_id).toBe(ACSM_DOI);
    expect(result.files.find((file) => file.name === 'src_aaaaaaaaaaaaaaaa.json')!.content.source_id).toBe('src_aaaaaaaaaaaaaaaa');
    expect(acsm.content.excerpts[0].text).toBe('R8-FIXTURE-RECORD-TEXT-TWO naïve café — “quoted”');
    expect(acsm.content.citation).toBe('Fixture ACSM. DOI 10.1249/jsr.0000000000000831; PMID 33790193');
    expect(acsm.content.document_name).toBe('Fixture ACSM (Backbone excerpts)');
  });

  test('every file passes the loader\'s own parser, and the printed lines carry no passage text', () => {
    const result = convert();
    for (const file of result.files) {
      const parsed = parseExcerptFile(file.name, Buffer.from(`${JSON.stringify(file.content, null, 2)}\n`, 'utf8'));
      expect(isInvalid(parsed)).toBe(false);
    }
    const printed = describeResult(result).join('\n');
    expect(printed).toContain('files: 3');
    expect(printed).toContain('excerpts: 3 (open_licence 0, licensed_excerpt_only 0, unknown 3)');
    expect(printed).toMatch(new RegExp(`- ${ACSM_ID}\\.json: 1 excerpt\\(s\\), \\d+ chars, unknown, content_sha256 [0-9a-f]{16}, source ${ACSM_DOI}\n`));
    expect(printed).toMatch(/- src_aaaaaaaaaaaaaaaa\.json: 1 excerpt\(s\), \d+ chars, unknown, content_sha256 [0-9a-f]{16}\n/);
    for (const text of FIXTURE_TEXTS) expect(printed).not.toContain(text);
  });

  test('a changed manifest, a changed Backbone file, or a crosswalk row that does not match its string stops the run', () => {
    expect(refusal(() => convert({ pins: { ...PINS, manifest: FREEZE_MANIFEST_SHA256_16 } }))).toMatch(/FREEZE_MANIFEST.json hashes to .*not the frozen 38b52df4c2d8d7a1/);
    expect(refusal(() => convert({ pins: { ...PINS, crosswalk: CROSSWALK_SHA256_16 } }))).toMatch(/crosswalk hashes to/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-'));
    try {
      fs.cpSync(FIXTURE, tmp, { recursive: true });
      const record = path.join(tmp, 'data/content/records/r8-fixture-record.json');
      fs.writeFileSync(record, fs.readFileSync(record, 'utf8').replace('TEXT-ONE', 'TEXT-1'));
      expect(refusal(() => convert({ backboneDir: tmp }))).toMatch(/differs from FREEZE_MANIFEST.json/);
      // A crosswalk whose hash for P003 is wrong (re-pinned): the string check stops it.
      const crosswalk = path.join(tmp, 'crosswalk.csv');
      fs.writeFileSync(crosswalk, fs.readFileSync(CROSSWALK, 'utf8').replace(/(P003,[^\n]*?,)([0-9a-f]{16})(,)/, '$10000000000000000$3'));
      expect(refusal(() => convert({ crosswalkFile: crosswalk, pins: { ...PINS, crosswalk: sha16(crosswalk) } }))).toMatch(/P003: the Backbone string .* is not the crosswalk's passage/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a source held to the budget with more than 20 passages needs --picks naming exactly 20 of them; an open source does not', () => {
    inTmp('r8-convert-budget-', (dir) => {
      const quotes = Array.from({ length: 22 }, (_, i) => `R8-FIXTURE-BUDGET-TEXT-${i}`);
      const run = miniBackbone(dir, quotes);
      expect(refusal(() => run({}))).toMatch(/src_bbbbbbbbbbbbbbbb holds 22 passages; --picks must name exactly 20/);
      const hashes = quotes.map(textHash);
      refusal(() => run({ src_bbbbbbbbbbbbbbbb: hashes.slice(0, 19) }));
      refusal(() => run({ src_bbbbbbbbbbbbbbbb: [...hashes.slice(0, 19), '0000000000000000'] }));
      refusal(() => run({ src_bbbbbbbbbbbbbbbb: [...hashes.slice(0, 19), hashes[0]] }));
      // The picks keep the crosswalk's order, whatever order they are listed in.
      const picked = run({ src_bbbbbbbbbbbbbbbb: hashes.slice(2).reverse() });
      expect(picked.files[0].content.excerpts.map((excerpt) => excerpt.text)).toEqual(quotes.slice(2));
      expect(picked.files[0].content.excerpts).toHaveLength(MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE);
      expect(run({}, 'open_licence').files[0].content.excerpts).toHaveLength(22);
    });
  });

  test('the 30,000-character budget stops a budgeted source; an open source may hold more', () => {
    inTmp('r8-convert-chars-', (dir) => {
      const half = MAX_EXCERPT_CHARACTERS_PER_NON_OWNED_SOURCE / 2;
      const run = miniBackbone(dir, [`R8-FIXTURE-LONG-A-${'a'.repeat(half)}`, `R8-FIXTURE-LONG-B-${'b'.repeat(half)}`]);
      expect(refusal(() => run({}, 'licensed_excerpt_only'))).toMatch(/src_bbbbbbbbbbbbbbbb would hold 30036 characters, over the budget/);
      expect(run({}, 'open_licence').files[0].characters).toBe(30036);
    });
  });

  test('a file the loader\'s own parser refuses stops the run', () => {
    inTmp('r8-convert-parse-', (dir) => {
      const run = miniBackbone(dir, [`R8-FIXTURE-TOO-LONG-${'c'.repeat(MAX_TEXT_LENGTH)}`]);
      expect(refusal(() => run({}, 'open_licence'))).toMatch(/src_bbbbbbbbbbbbbbbb\.json: .*text is 20020 characters; the limit is 20000/);
    });
  });

  test('the length is counted in code points, as table 3 counted it: a UTF-16 count or a wrong count stops the run', () => {
    const astral = 'R8-FIXTURE-ASTRAL-TEXT \u{1F600} \u{1D538}';
    expect(astral.length).not.toBe(Array.from(astral).length);
    inTmp('r8-convert-astral-', (dir) => {
      expect(miniBackbone(dir, [astral])().files[0].content.excerpts[0].text).toBe(astral);
    });
    inTmp('r8-convert-utf16-', (dir) => {
      expect(refusal(miniBackbone(dir, [astral], { chars: (quote) => quote.length }))).toMatch(/P100: the Backbone string .* is not the crosswalk's passage/);
    });
    inTmp('r8-convert-wrong-', (dir) => {
      refusal(miniBackbone(dir, ['R8-FIXTURE-PLAIN-TEXT'], { chars: (quote) => quote.length + 1 }));
    });
  });

  test('a Backbone file that is not JSON stops the run without quoting it; a byte-order mark is read; a missing file is named', () => {
    inTmp('r8-convert-nan-', (dir) => {
      const run = miniBackbone(dir, ['R8-FIXTURE-JSON-TEXT'], { fileText: '{"record": {"evidence": [{"quote": "R8-FIXTURE-JSON-TEXT", "x": NaN}]}}' });
      expect(refusal(run)).toBe('data/mini.json: not valid JSON');
    });
    inTmp('r8-convert-bom-', (dir) => {
      const run = miniBackbone(dir, ['R8-FIXTURE-BOM-TEXT'], { fileText: `\uFEFF${JSON.stringify({ record: { evidence: [{ quote: 'R8-FIXTURE-BOM-TEXT' }] } })}` });
      expect(run().files[0].content.excerpts[0].text).toBe('R8-FIXTURE-BOM-TEXT');
    });
    inTmp('r8-convert-gone-', (dir) => {
      const run = miniBackbone(dir, ['R8-FIXTURE-GONE-TEXT']);
      fs.rmSync(path.join(dir, 'data/mini.json'));
      expect(refusal(run)).toMatch(/^data\/mini\.json is in FREEZE_MANIFEST.json but not in the Backbone folder$/);
    });
  });

  test('a citation takes one full stop after a title that ends a sentence', () => {
    const withStop = sources();
    withStop.bySeedId.set('src_aaaaaaaaaaaaaaaa', { ...withStop.bySeedId.get('src_aaaaaaaaaaaaaaaa')!, title: 'Fixture source A.' });
    const file = convert({ sources: withStop }).files.find((entry) => entry.content.source_id === 'src_aaaaaaaaaaaaaaaa')!;
    expect(file.content.citation).toBe('Fixture source A. DOI 10.0000/fix.a');
  });

  test('output inside the repository, or into a folder that is not empty, is refused; outside it is written', () => {
    const result = convert();
    expect(refusal(() => writeOutput(path.join(REPO_ROOT, 'tmp-r8-out'), result.files))).toMatch(/inside the repository/);
    expect(refusal(() => writeOutput(REPO_ROOT, result.files))).toMatch(/inside the repository/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-out-'));
    try {
      fs.writeFileSync(path.join(tmp, 'other.txt'), 'x');
      expect(refusal(() => writeOutput(tmp, result.files))).toMatch(/not empty/);
      const out = path.join(tmp, 'out');
      writeOutput(out, result.files);
      expect(fs.readdirSync(out).sort()).toEqual(result.files.map((file) => file.name).sort());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(fs.existsSync(path.join(REPO_ROOT, 'tmp-r8-out'))).toBe(false);
  });

  test('the output guard resolves symlinks, reads a folder named ..out as inside, and refuses any git checkout', () => {
    inTmp('r8-convert-guard-', (dir) => {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
      fs.mkdirSync(path.join(repo, 'inner'));
      const inside = /inside the repository/;
      expect(refusal(() => checkOutput(path.join(repo, '..out'), repo))).toMatch(inside);
      expect(refusal(() => checkOutput(path.join(repo, 'inner', '..', 'x'), repo))).toMatch(inside);
      fs.symlinkSync(repo, path.join(dir, 'link-to-repo'), 'junction');
      expect(refusal(() => checkOutput(path.join(dir, 'link-to-repo', 'out'), repo))).toMatch(inside);
      fs.symlinkSync(path.join(repo, 'inner'), path.join(dir, 'link-to-inner'), 'junction');
      expect(refusal(() => checkOutput(path.join(dir, 'link-to-inner'), repo))).toMatch(inside);
      // Another checkout (a second clone; the main checkout of a worktree): refused by its .git.
      fs.mkdirSync(path.join(dir, 'other-clone', '.git'), { recursive: true });
      expect(refusal(() => checkOutput(path.join(dir, 'other-clone', 'deep', 'out'), repo))).toMatch(/inside the git checkout/);
      // A sibling whose name starts with the repository's is outside it.
      expect(checkOutput(path.join(dir, 'repo-out'), repo)).toBe(path.join(fs.realpathSync.native(dir), 'repo-out'));
    });
  });

  test('a passage under the USA Boxing 2026 rule book key goes to its seed source (Q-R8-8 A)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-usab-'));
    try {
      const lines = fs.readFileSync(CROSSWALK, 'utf8').split('\n');
      const at = lines.findIndex((line) => line.startsWith('P003,'));
      lines[at] = lines[at].replace('doi:10.0000/fix.1', 'EXT-USAB-RB2026').replace('src_bbbbbbbbbbbbbbbb', 'MISSING');
      const crosswalk = path.join(tmp, 'crosswalk.csv');
      fs.writeFileSync(crosswalk, lines.join('\n'));
      const withRuleBook = sources();
      withRuleBook.bySeedId.set('src_7bf263ff361fe0e5', { sourceId: 'src_7bf263ff361fe0e5', title: 'Fixture rule book', doi: '', pmid: '', rights: 'unknown', reference: null });
      const result = convert({ crosswalkFile: crosswalk, pins: { ...PINS, crosswalk: sha16(crosswalk) }, sources: withRuleBook });
      expect(result.files.map((file) => file.name)).toContain('src_7bf263ff361fe0e5.json');
      expect(result.files.map((file) => file.name)).not.toContain('src_bbbbbbbbbbbbbbbb.json');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('JSON pointers: ~1 and ~0, and a pointer that does not resolve stops', () => {
    expect(resolvePointer({ 'a/b': { '~c': [0, 'x'] } }, '/a~1b/~0c/1')).toBe('x');
    expect(() => resolvePointer({ a: [] }, '/a/3')).toThrow(/does not resolve/);
  });
});

describe('the Library sources from the pinned R8P tables', () => {
  test('980 seed sources and 85 registrations, with their classes and fixed ids; the rule book is its seed source', () => {
    const { bySeedId, byRegistrationKey } = loadLibrarySources(REPO_ROOT);
    expect(bySeedId.size).toBe(980);
    expect(byRegistrationKey.size).toBe(85);
    expect(byRegistrationKey.has('EXT-USAB-RB2026')).toBe(false);
    expect(bySeedId.get('src_7bf263ff361fe0e5')).toMatchObject({ rights: 'unknown' });
    expect(byRegistrationKey.get('EXT-ACSM-2021')).toMatchObject({ sourceId: ACSM_ID, rights: 'unknown', doi: '10.1249/jsr.0000000000000831', reference: ACSM_DOI });
    // R8-5: the 82 registrations with a DOI or PMID go by their publication; the three without, and every seed source, by id.
    expect([...byRegistrationKey.values()].filter((source) => source.reference !== null)).toHaveLength(82);
    expect(byRegistrationKey.get('EXT-PA-58-21')?.reference).toBeNull();
    expect(byRegistrationKey.get('doi:10.1007/s40279-021-01587-7')).toMatchObject({ rights: 'open_licence', reference: 'doi:10.1007/s40279-021-01587-7' });
    expect([...bySeedId.values()].every((source) => source.reference === null)).toBe(true);
    expect(bySeedId.get('src_5c6fe7cddf1e00f7')?.rights).toBe('open_licence');
    expect(bySeedId.get('src_43614d5c172b8c97')?.rights).toBe('open_licence');
  });
});
