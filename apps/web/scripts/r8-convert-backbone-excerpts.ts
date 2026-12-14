import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from '../src/server/pilot/contentImport/csv';
import { registrationReference, registrationSourceId, loadRegistrations, REGISTER_LIST_FILE, SEED_EQUIVALENTS } from '../src/server/pilot/libraryR8Registration';
import { FEDERAL_WORKS_FILE, loadRuledRightsList, RIGHTS_LIST_FILE } from '../src/server/pilot/libraryRightsApply';
import {
  canonicalContentSha256,
  EXCERPT_FILE_FORMAT,
  isInvalid,
  MAX_CITATION_LENGTH,
  MAX_DOCUMENT_NAME_LENGTH,
  MAX_LOCATOR_LENGTH,
  parseExcerptFile,
  type ExcerptFileContent,
} from '../src/server/pilot/licensedExcerptLoader';
import { isExcerptBudgeted, MAX_EXCERPT_CHARACTERS_PER_NON_OWNED_SOURCE, MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE } from '../src/server/pilot/shadowLibrary';

// R8-3: THE FROZEN BACKBONE'S QUOTES -> LICENSED-EXCERPT LOADER FILES (lane R8;
// plan docs/current/R8_LICENSED_EXCERPTS_PLAN.md section 3).
//
//   npm run r8:convert-excerpts -- <frozen Backbone folder> --out <folder outside the repo> [--picks <json>]
//
// App Overwatch runs it on Jason's PC, where the frozen Backbone is, and uploads
// the output to the private container. THE OUTPUT IS NEVER COMMITTED: it is
// licensed text (OD-2026-10-02-013 answer 2A). The converter refuses an --out
// inside this repository or any git checkout, or one that is not empty, and
// prints no passage text: counts, ids, hashes and lengths only. No error
// message quotes a Backbone file (parseJson).
//
// WHAT IT READS, ALL PINNED: FREEZE_MANIFEST.json (sha256[:16] FREEZE_MANIFEST_SHA256_16)
// and every Backbone file it opens against that manifest; R8P table 3, the
// passage crosswalk (CROSSWALK_SHA256_16), for which passages exist and where;
// tables 1, 2 and 4 through the R8 modules, for each Library source's title,
// identifiers and class.
//
// FOR EACH CROSSWALK ROW: resolve its JSON pointer in its file (a record row's
// pointer names the evidence entry, so `/quote` is appended; r8p-verification
// 3e) and require the string's sha256[:16] and length to equal the row's.
// Group by Library source (Q-R8PV-1 A): the seed id, the seed id a table 4 key
// is known to be (SEED_EQUIVALENTS: the USA Boxing 2026 rule book, Q-R8-8 A), or
// the fixed registration id of the table 4 key (ACSM's record key is the
// catalog source). An exact
// duplicate on one source is written once.
//
// WHICH ID THE FILE NAMES (R8-5): a seed source by its seed id, the same on every
// target. A registered source with a DOI or PMID by that publication
// (registrationReference): production's shelf already held two of them under
// ids the screen minted, and one container serves both targets, so the loader
// resolves the publication to the target's own source. The three registered
// sources with neither go by their fixed id. Every file is named <fixed id>.json.
//
// LOCATOR (App Overwatch, #2285, Q-R8-6): a catalog passage takes its entry's
// `location`, and one whose `location` is blank is held out and listed by
// passage id and hash; a record passage takes RECORD_LOCATOR.
//
// BUDGET: a source held to the excerpt budget (not ppbf_owned or open_licence)
// with more than 20 excerpts keeps exactly the passages its --picks entry
// names (ACSM 2021: App Overwatch's 20 by its stated rule, Q-R8-5 B), or the
// run stops. Every file is checked with the loader's own parseExcerptFile.

export const FREEZE_MANIFEST_SHA256_16 = '38b52df4c2d8d7a1';
export const CROSSWALK_FILE = 'docs/research/claude-science/2026-11-29-r8p-rights-list-and-crosswalk-3-passage-crosswalk.csv';
export const CROSSWALK_SHA256_16 = '8dea50b3515515b1';
export const RECORD_LOCATOR = 'location not recorded in the Backbone';
const ACSM_RECORD_KEY = 'doi:10.1249/jsr.0000000000000831';
const ACSM_KEY = 'EXT-ACSM-2021';
const REPO_ROOT = path.resolve(__dirname, '../../..');

export class ConvertError extends Error {}

const sha16 = (bytes: Buffer | string) => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/**
 * JSON.parse without its message: V8 quotes the text around the error, which in
 * a Backbone file is passage text. A leading byte-order mark is dropped, as the
 * loader drops it (a file saved by Windows PowerShell carries one).
 */
function parseJson(bytes: Buffer, label: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new ConvertError(`${label}: not valid JSON`);
  }
}

/** `reference`: the publication the file names the source by (R8-5), or null to name `sourceId`. */
export interface LibrarySource { sourceId: string; title: string; doi: string; pmid: string; rights: string; reference: string | null }

export interface ConvertInput {
  backboneDir: string;
  crosswalkFile: string;
  /** Library source for a crosswalk row: seed id, or registration key -> its record. */
  sources: { bySeedId: Map<string, LibrarySource>; byRegistrationKey: Map<string, LibrarySource> };
  picks: Record<string, string[]>;
  pins?: { manifest: string; crosswalk: string };
}

export interface ConvertedFile { name: string; content: ExcerptFileContent; rights: string; characters: number }
export interface ConvertResult { files: ConvertedFile[]; heldOut: Array<{ passageId: string; hash: string; reason: string }>; rows: number; duplicates: number }

/** RFC 6901: `/a/0/b`, with ~1 for '/' and ~0 for '~'. */
export function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) throw new ConvertError(`bad JSON pointer ${JSON.stringify(pointer)}`);
  return pointer.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~')).reduce<unknown>((node, key) => {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, key)) throw new ConvertError(`JSON pointer ${pointer} does not resolve`);
    return (node as Record<string, unknown>)[key];
  }, document);
}

function readManifest(backboneDir: string, expected: string): Map<string, string> {
  const file = path.join(backboneDir, 'FREEZE_MANIFEST.json');
  if (!fs.existsSync(file)) throw new ConvertError(`not found: ${file}`);
  const bytes = fs.readFileSync(file);
  if (sha16(bytes) !== expected) throw new ConvertError(`FREEZE_MANIFEST.json hashes to ${sha16(bytes)}, not the frozen ${expected}`);
  const manifest = parseJson(bytes, 'FREEZE_MANIFEST.json') as { files?: Array<{ path: string; sha256_16: string }> };
  if (!Array.isArray(manifest.files)) throw new ConvertError('FREEZE_MANIFEST.json: files[] is missing');
  return new Map(manifest.files.map((entry) => [entry.path, entry.sha256_16]));
}

export function convertBackboneExcerpts(input: ConvertInput): ConvertResult {
  const pins = input.pins ?? { manifest: FREEZE_MANIFEST_SHA256_16, crosswalk: CROSSWALK_SHA256_16 };
  const manifest = readManifest(input.backboneDir, pins.manifest);
  const crosswalkBytes = fs.readFileSync(input.crosswalkFile);
  if (sha16(crosswalkBytes) !== pins.crosswalk) throw new ConvertError(`the crosswalk hashes to ${sha16(crosswalkBytes)}, not the pinned ${pins.crosswalk}`);
  const table = readCsv(crosswalkBytes.toString('utf8'));
  if (table.problems.length > 0) throw new ConvertError(`crosswalk: ${table.problems[0].message}`);
  const col = (name: string) => {
    const index = table.header.indexOf(name);
    if (index < 0) throw new ConvertError(`crosswalk: no ${name} column`);
    return index;
  };
  const c = Object.fromEntries(['passage_id', 'kind', 'backbone_source_key', 'first_file', 'first_json_pointer', 'passage_sha256_16', 'chars', 'seed_source_id']
    .map((name) => [name, col(name)]));

  const documents = new Map<string, unknown>();
  const open = (rel: string): unknown => {
    if (!documents.has(rel)) {
      if (!manifest.has(rel)) throw new ConvertError(`${rel} is not in FREEZE_MANIFEST.json`);
      const file = path.join(input.backboneDir, ...rel.split('/'));
      if (!fs.existsSync(file)) throw new ConvertError(`${rel} is in FREEZE_MANIFEST.json but not in the Backbone folder`);
      const bytes = fs.readFileSync(file);
      if (manifest.get(rel) !== sha16(bytes)) throw new ConvertError(`${rel}: hash ${sha16(bytes)} differs from FREEZE_MANIFEST.json; the frozen Backbone has changed`);
      documents.set(rel, parseJson(bytes, rel));
    }
    return documents.get(rel);
  };

  const bySource = new Map<string, { source: LibrarySource; excerpts: Array<{ locator: string; text: string; hash: string }> }>();
  const heldOut: ConvertResult['heldOut'] = [];
  let duplicates = 0;
  for (const { cells } of table.records) {
    const [passageId, kind, key, file, pointer, hash] = [c.passage_id, c.kind, c.backbone_source_key, c.first_file, c.first_json_pointer, c.passage_sha256_16].map((i) => cells[i]);
    const document = open(file);
    const text = resolvePointer(document, kind === 'record' ? `${pointer}/quote` : pointer);
    if (typeof text !== 'string' || sha16(Buffer.from(text, 'utf8')) !== hash || Array.from(text).length !== Number(cells[c.chars])) {
      throw new ConvertError(`${passageId}: the Backbone string at ${file}${pointer} is not the crosswalk's passage ${hash}`);
    }
    let locator = RECORD_LOCATOR;
    if (kind === 'catalog') {
      const entry = resolvePointer(document, pointer.replace(/\/quotes\/\d+$/, '')) as Record<string, unknown>;
      locator = typeof entry?.location === 'string' ? entry.location.trim() : '';
      if (!locator || locator.length > MAX_LOCATOR_LENGTH) {
        heldOut.push({ passageId, hash, reason: locator ? 'location longer than 200 characters' : 'no location on its catalog entry' });
        continue;
      }
    } else if (kind !== 'record') {
      throw new ConvertError(`${passageId}: kind ${JSON.stringify(kind)}`);
    }
    const seedId = cells[c.seed_source_id] !== 'MISSING' ? cells[c.seed_source_id] : SEED_EQUIVALENTS[key] ?? 'MISSING';
    const source = seedId !== 'MISSING'
      ? input.sources.bySeedId.get(seedId)
      : input.sources.byRegistrationKey.get(key === ACSM_RECORD_KEY ? ACSM_KEY : key);
    if (!source) throw new ConvertError(`${passageId}: no Library source for ${seedId !== 'MISSING' ? seedId : key}`);
    const group = bySource.get(source.sourceId) ?? { source, excerpts: [] };
    bySource.set(source.sourceId, group);
    if (group.excerpts.some((excerpt) => excerpt.hash === hash)) {
      duplicates += 1;
      continue;
    }
    group.excerpts.push({ locator, text, hash });
  }

  const files: ConvertedFile[] = [];
  for (const { source, excerpts: all } of [...bySource.values()].sort((a, b) => a.source.sourceId.localeCompare(b.source.sourceId))) {
    let excerpts = all;
    if (isExcerptBudgeted(source.rights) && all.length > MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE) {
      const picked = input.picks[source.sourceId];
      if (!picked || picked.length !== MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE || new Set(picked).size !== picked.length
        || picked.some((hash) => !all.some((excerpt) => excerpt.hash === hash))) {
        throw new ConvertError(`${source.sourceId} holds ${all.length} passages; --picks must name exactly ${MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE} of its passage hashes`);
      }
      excerpts = all.filter((excerpt) => picked.includes(excerpt.hash));
    }
    const characters = excerpts.reduce((sum, excerpt) => sum + Array.from(excerpt.text).length, 0);
    if (isExcerptBudgeted(source.rights) && characters > MAX_EXCERPT_CHARACTERS_PER_NON_OWNED_SOURCE) {
      throw new ConvertError(`${source.sourceId} would hold ${characters} characters, over the budget`);
    }
    const ids = [source.doi && `DOI ${source.doi}`, source.pmid && `PMID ${source.pmid}`].filter(Boolean).join('; ');
    const suffix = ' (Backbone excerpts)';
    const content: ExcerptFileContent = {
      format: EXCERPT_FILE_FORMAT,
      source_id: source.reference ?? source.sourceId,
      document_name: `${source.title.slice(0, MAX_DOCUMENT_NAME_LENGTH - suffix.length).trim()}${suffix}`,
      // A title that already ends a sentence takes no second full stop.
      citation: (ids ? `${source.title}${/[.?!]$/.test(source.title) ? '' : '.'} ${ids}` : source.title).slice(0, MAX_CITATION_LENGTH).trim(),
      excerpts: excerpts.map(({ locator, text }) => ({ locator, text })),
    };
    const name = `${source.sourceId}.json`;
    const parsed = parseExcerptFile(name, Buffer.from(JSON.stringify(content), 'utf8'));
    if (isInvalid(parsed)) throw new ConvertError(`${name}: ${parsed.problems.join('; ')}`);
    files.push({ name, content, rights: source.rights, characters });
  }
  return { files, heldOut, rows: table.records.length, duplicates };
}

/** The Library sources from R8P tables 1, 2 and 4, as the R8 modules read them (pinned, rulings applied). */
export function loadLibrarySources(repoRoot = REPO_ROOT): ConvertInput['sources'] {
  const rights = new Map(loadRuledRightsList({ rightsListFile: path.join(repoRoot, RIGHTS_LIST_FILE), federalWorksFile: path.join(repoRoot, FEDERAL_WORKS_FILE) })
    .map((row) => [row.sourceId, row.target as string]));
  const table1 = readCsv(fs.readFileSync(path.join(repoRoot, RIGHTS_LIST_FILE), 'utf8'));
  const at = (name: string) => table1.header.indexOf(name);
  const bySeedId = new Map(table1.records.map(({ cells }) => [cells[at('seed_source_id')], {
    sourceId: cells[at('seed_source_id')], title: cells[at('title_seed')].trim(), doi: cells[at('doi')], pmid: cells[at('pmid')],
    rights: rights.get(cells[at('seed_source_id')]) as string, reference: null,
  }]));
  const byRegistrationKey = new Map(loadRegistrations(path.join(repoRoot, REGISTER_LIST_FILE)).map((entry) => [entry.sourceKey, {
    sourceId: entry.sourceId, title: entry.title, doi: entry.metadata.doi ?? '', pmid: entry.metadata.pmid ?? '', rights: entry.rightsStatus,
    reference: registrationReference(entry),
  }]));
  for (const [key, entry] of byRegistrationKey) {
    if (entry.sourceId !== registrationSourceId(key)) throw new ConvertError(`${key}: registration id is not the fixed id`);
  }
  return { bySeedId, byRegistrationKey };
}

/** A path with its nearest existing ancestor resolved through symlinks and junctions. */
function resolveReal(target: string): string {
  let existing = path.resolve(target);
  const rest: string[] = [];
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync.native(existing), ...rest);
}

/**
 * Refuses an --out inside this repository, inside any other git checkout (a
 * second clone, a worktree's main checkout), or one that is not empty; both
 * paths are compared after symlinks and junctions are resolved. Run before
 * anything is read.
 */
export function checkOutput(outDir: string, repoRoot = REPO_ROOT): string {
  const out = resolveReal(outDir);
  const relative = path.relative(resolveReal(repoRoot), out);
  const outside = path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`);
  if (!outside) throw new ConvertError('--out is inside the repository; licensed text never goes in the repository (OD-2026-10-02-013 2A)');
  for (let dir = out; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) throw new ConvertError(`--out is inside the git checkout ${dir}; licensed text never goes in a repository (OD-2026-10-02-013 2A)`);
    if (path.dirname(dir) === dir) break;
  }
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new ConvertError(`--out ${out} is not empty`);
  return out;
}

/** Writes the files, after checkOutput. */
export function writeOutput(outDir: string, files: ConvertedFile[], repoRoot = REPO_ROOT): void {
  const out = checkOutput(outDir, repoRoot);
  fs.mkdirSync(out, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(out, file.name), `${JSON.stringify(file.content, null, 2)}\n`);
}

/** The run as log lines: counts, ids, hashes and lengths. Never passage text or a locator. */
export function describeResult(result: ConvertResult): string[] {
  const excerpts = result.files.reduce((sum, file) => sum + file.content.excerpts.length, 0);
  const byClass = (rights: string) => result.files.filter((file) => file.rights === rights).reduce((sum, file) => sum + file.content.excerpts.length, 0);
  const lines = [
    `crosswalk_rows: ${result.rows}`,
    `duplicates_written_once: ${result.duplicates}`,
    `held_out: ${result.heldOut.length}`,
    `files: ${result.files.length}`,
    `excerpts: ${excerpts} (open_licence ${byClass('open_licence')}, licensed_excerpt_only ${byClass('licensed_excerpt_only')}, unknown ${byClass('unknown')})`,
  ];
  for (const held of result.heldOut) lines.push(`- held out ${held.passageId} ${held.hash}: ${held.reason}`);
  for (const file of result.files) {
    const by = `${file.content.source_id}.json` === file.name ? '' : `, source ${file.content.source_id}`;
    lines.push(`- ${file.name}: ${file.content.excerpts.length} excerpt(s), ${file.characters} chars, ${file.rights}, content_sha256 ${canonicalContentSha256(file.content).slice(0, 16)}${by}`);
  }
  return lines;
}

function main(argv: string[]): void {
  const positional: string[] = [];
  let out = '';
  let picksFile = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') out = argv[(i += 1)] ?? '';
    else if (argv[i] === '--picks') picksFile = argv[(i += 1)] ?? '';
    else if (argv[i].startsWith('--')) throw new ConvertError(`unknown option ${argv[i]}`);
    else positional.push(argv[i]);
  }
  if (positional.length !== 1 || !out) throw new ConvertError('usage: r8:convert-excerpts -- <frozen Backbone folder> --out <folder outside the repo> [--picks <json>]');
  checkOutput(out);
  const picks = picksFile ? parseJson(fs.readFileSync(picksFile), 'the picks file') as Record<string, string[]> : {};
  const result = convertBackboneExcerpts({
    backboneDir: path.resolve(positional[0]), crosswalkFile: path.join(REPO_ROOT, CROSSWALK_FILE), sources: loadLibrarySources(), picks,
  });
  writeOutput(out, result.files);
  for (const line of describeResult(result)) console.log(line);
  console.log(`written to ${path.resolve(out)} (outside the repository; upload to the private container, never commit)`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`r8-convert-backbone-excerpts stopped: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
