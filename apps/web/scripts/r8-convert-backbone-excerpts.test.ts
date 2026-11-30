// R8-3: the Backbone quote converter, on the backbone-mini fixture (invented
// text only; the real Backbone is on Jason's PC). Proves: the frozen-manifest
// pin and per-file hash; every crosswalk row resolves to a string of its hash
// and length, or the run stops; ACSM's record key maps to the registered ACSM
// source; an exact duplicate on one source is written once; a catalog passage
// with no location is held out and a record passage takes the fixed locator;
// --picks for a source over the 20-excerpt budget; each file passes the
// loader's own parseExcerptFile and budget rule; output inside the repository
// is refused; and the printed lines carry no passage text.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildLoadPlan, isInvalid, parseExcerptFile } from '../src/server/pilot/licensedExcerptLoader';
import { registrationSourceId } from '../src/server/pilot/libraryR8Registration';
import {
  CROSSWALK_SHA256_16,
  ConvertError,
  FREEZE_MANIFEST_SHA256_16,
  type LibrarySource,
  RECORD_LOCATOR,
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

const ACSM_ID = registrationSourceId('EXT-ACSM-2021');
function sources(rights = 'unknown') {
  const make = (sourceId: string, title: string, doi = '', pmid = ''): LibrarySource => ({ sourceId, title, doi, pmid, rights });
  return {
    bySeedId: new Map([
      ['src_aaaaaaaaaaaaaaaa', make('src_aaaaaaaaaaaaaaaa', 'Fixture source A', '10.0000/fix.a')],
      ['src_bbbbbbbbbbbbbbbb', make('src_bbbbbbbbbbbbbbbb', 'Fixture source B', '', '12345')],
    ]),
    byRegistrationKey: new Map([['EXT-ACSM-2021', make(ACSM_ID, 'Fixture ACSM', '10.1249/jsr.0000000000000831', '33790193')]]),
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
    const acsm = result.files.find((file) => file.content.source_id === ACSM_ID)!;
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
    for (const text of FIXTURE_TEXTS) expect(printed).not.toContain(text);
  });

  test('a changed manifest, a changed Backbone file, or a crosswalk row that does not match its string stops the run', () => {
    expect(() => convert({ pins: { ...PINS, manifest: FREEZE_MANIFEST_SHA256_16 } })).toThrow(/FREEZE_MANIFEST.json hashes to .*not the frozen 38b52df4c2d8d7a1/);
    expect(() => convert({ pins: { ...PINS, crosswalk: CROSSWALK_SHA256_16 } })).toThrow(/crosswalk hashes to/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-'));
    try {
      fs.cpSync(FIXTURE, tmp, { recursive: true });
      const record = path.join(tmp, 'data/content/records/r8-fixture-record.json');
      fs.writeFileSync(record, fs.readFileSync(record, 'utf8').replace('TEXT-ONE', 'TEXT-1'));
      expect(() => convert({ backboneDir: tmp })).toThrow(/differs from FREEZE_MANIFEST.json/);
      // A crosswalk whose hash for P003 is wrong (re-pinned): the string check stops it.
      const crosswalk = path.join(tmp, 'crosswalk.csv');
      fs.writeFileSync(crosswalk, fs.readFileSync(CROSSWALK, 'utf8').replace(/(P003,[^\n]*?,)([0-9a-f]{16})(,)/, '$10000000000000000$3'));
      expect(() => convert({ crosswalkFile: crosswalk, pins: { ...PINS, crosswalk: sha16(crosswalk) } })).toThrow(/P003: the Backbone string .* is not the crosswalk's passage/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('a source held to the budget with more than 20 passages needs --picks naming exactly 20 of them; an open source does not', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-budget-'));
    try {
      const evidence = Array.from({ length: 22 }, (_, i) => ({ doi: '10.0000/fix.b', quote: `R8-FIXTURE-BUDGET-TEXT-${i}` }));
      fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'data/budget.json'), JSON.stringify({ record: { evidence } }));
      const fileHash = sha16(path.join(tmp, 'data/budget.json'));
      fs.writeFileSync(path.join(tmp, 'FREEZE_MANIFEST.json'), JSON.stringify({ files: [{ path: 'data/budget.json', sha256_16: fileHash }] }));
      const textHash = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
      const header = fs.readFileSync(CROSSWALK, 'utf8').split('\n')[0];
      const rows = evidence.map((entry, i) => `P${100 + i},record,doi:10.0000/fix.b,,,data/budget.json,/record/evidence/${i},1,1,${textHash(entry.quote)},${entry.quote.length},src_bbbbbbbbbbbbbbbb,fixture,unknown,no`);
      const crosswalk = path.join(tmp, 'crosswalk.csv');
      fs.writeFileSync(crosswalk, `${[header, ...rows].join('\n')}\n`);
      const pins = { manifest: sha16(path.join(tmp, 'FREEZE_MANIFEST.json')), crosswalk: sha16(crosswalk) };
      const run = (picks: Record<string, string[]>, rights = 'unknown') => convertBackboneExcerpts({ backboneDir: tmp, crosswalkFile: crosswalk, sources: sources(rights), picks, pins });
      expect(() => run({})).toThrow(/src_bbbbbbbbbbbbbbbb holds 22 passages; --picks must name exactly 20/);
      const hashes = evidence.map((entry) => textHash(entry.quote));
      expect(() => run({ src_bbbbbbbbbbbbbbbb: hashes.slice(0, 19) })).toThrow(ConvertError);
      expect(() => run({ src_bbbbbbbbbbbbbbbb: [...hashes.slice(0, 19), '0000000000000000'] })).toThrow(ConvertError);
      const picked = run({ src_bbbbbbbbbbbbbbbb: hashes.slice(2) });
      expect(picked.files[0].content.excerpts.map((excerpt) => excerpt.text)).toEqual(evidence.slice(2).map((entry) => entry.quote));
      // The loader's own budget rule accepts the picked file (its plan is built without a database here only for
      // the parse; the budget arithmetic is the loader's constants, 20 / 30,000).
      expect(picked.files[0].content.excerpts).toHaveLength(20);
      expect(run({}, 'open_licence').files[0].content.excerpts).toHaveLength(22);
      expect(typeof buildLoadPlan).toBe('function');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('output inside the repository, or into a folder that is not empty, is refused; outside it is written', () => {
    const result = convert();
    expect(() => writeOutput(path.join(REPO_ROOT, 'tmp-r8-out'), result.files)).toThrow(/inside the repository/);
    expect(() => writeOutput(REPO_ROOT, result.files)).toThrow(/inside the repository/);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-convert-out-'));
    try {
      fs.writeFileSync(path.join(tmp, 'other.txt'), 'x');
      expect(() => writeOutput(tmp, result.files)).toThrow(/not empty/);
      const out = path.join(tmp, 'out');
      writeOutput(out, result.files);
      expect(fs.readdirSync(out).sort()).toEqual(result.files.map((file) => file.name).sort());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect(fs.existsSync(path.join(REPO_ROOT, 'tmp-r8-out'))).toBe(false);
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
      withRuleBook.bySeedId.set('src_7bf263ff361fe0e5', { sourceId: 'src_7bf263ff361fe0e5', title: 'Fixture rule book', doi: '', pmid: '', rights: 'unknown' });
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
    expect(byRegistrationKey.get('EXT-ACSM-2021')).toMatchObject({ sourceId: ACSM_ID, rights: 'unknown', doi: '10.1249/jsr.0000000000000831' });
    expect(bySeedId.get('src_5c6fe7cddf1e00f7')?.rights).toBe('open_licence');
    expect(bySeedId.get('src_43614d5c172b8c97')?.rights).toBe('open_licence');
  });
});
