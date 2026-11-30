#!/usr/bin/env node
// DOC-154 SHEETS 3 AND 4: THE 5-DAYS AND 6-DAYS FIGHT-WEEK WEIGH-IN CHECKLISTS (lane PL2).
//
//   node scripts/doc154-weigh-in-sheets-load.mjs [--check] [--seed <seed-data folder>]
//
// OD-2026-11-29-002: PL2 J1 A (the two sheets load verbatim as sheets 3 and 4 of the DOC-154
// library track; OD-2026-11-16-002 ruling 2 makes the 6-days sheet DOC-154), O1 A (a new version
// of the DOC-154 track), O3 A (a repo-side load; lane YR's frozen exporter is not changed).
//
// A REPO-SIDE LOAD, KEPT APART FROM THE FROZEN EXPORTER. It reads the two sheets' text from the
// source-text file committed for this lane (SOURCE_FILE; App Overwatch checked it word for word
// against the 5-days SharePoint PDF and the 6-days Library Intake PDF) and stops unless that file's
// sha256 is SOURCE_SHA256. It adds the two sheets to the committed DOC-154 row of
// seed_training_tracks.csv and changes nothing else in the file.
//
// A NEW VERSION, NOT A NEW ROW. A package row's version is decided by the content-import tool: a
// changed track becomes the next version at load and the old version is kept as it was
// (CONTENT_PACKAGE_CONTRACT.md, training tracks). So the row keeps its id and version 1 here, and
// a gym that holds lane YR's row gets version 2 when App Overwatch loads it. Lane HW edited a lane
// YR track row the same way (#1980). Lane YR's exporter refuses to overwrite a row edited in the
// repo, so a rerun of it names this row and writes nothing unless --allow-overwrite.
//
// LANE YR'S ROW STAYS UNDER IT. Taking this lane's additions back out of the committed row must
// give lane YR's row byte for byte (V1_ROW_SHA256); otherwise the load stops. Sheets 1 and 2 and
// the two USA Boxing lines beside them are not touched.
//
// COPY, NEVER REWORD. Each line of a sheet is one block, in order: the title is the group's
// heading (as on sheets 1 and 2); a line starting with the checkbox mark "[ ] " is a checkbox
// block and a line starting "• " a bullet block (the mark is the block's type, as across the
// library); a header line with blanks ("____") is a text block, kept as printed, blanks blank; an
// all-capitals line is a subheading. Any other line stops the load. Nothing is drafted.
//
// PL2-B adds ruling 2's 10 notes beside four lines of each sheet (see RULING 2'S NOTES below).
//
// --check writes nothing: it exits 1 if the committed file is not what this load writes.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ExportError, readCsv, sortedJson, writeCsv } from './backbone-export-ft1-track.mjs';
import { BESIDE_LINE } from './backbone-export-youth-recreational.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../../..');
export const SOURCE_FILE = 'docs/research/claude-science/2026-11-30-pl2-doc154-sheets-3-4-source-text.md';
export const SOURCE_SHA256 = 'a2288610872fa75e9aed5c170bfd657139e5a16937d88b1e1cdee12a02dc47e3';
export const TRACKS_FILE = 'training-tracks/seed_training_tracks.csv';
export const DOC154_TRACK_ID = 'trk_98f1b755dce913';
/** sha256 of lane YR's DOC-154 row as committed (main 9a16d32, line 31), written as one CSV line with its newline. */
export const V1_ROW_SHA256 = '295aabb7f57ef45127e4b99fe9f90a359b78812a4385f64942bbe9c0fc274ca0';
const RULING = 'OD-2026-11-29-002';

/** The two sheets, as the source-text file names them, and where each source file is. */
export const SHEETS = [
  {
    order: 3,
    section: 'DOC-154 sheet 3',
    heading: '## Sheet 3: 5 DAYS OUT FROM WEIGH-IN',
    source: 'DOC-154 (5_Days_Out_Weigh_In_Checklist.pdf, SharePoint PPBFOperationsHub/Shared Documents/COACH__Standards)',
    source_read: 'One Microsoft 365 read by App Overwatch on Jason\'s approval, 2026-11-30 (OD-2026-11-29-002 PL2 J2; OD-2026-11-16-002); file last modified 2026-02-02T18:08:26Z',
    counts: { text: 2, subheading: 4, checkbox: 14, bullet: 3 },
  },
  {
    order: 4,
    section: 'DOC-154 sheet 4',
    heading: '## Sheet 4: 6 DAYS OUT FROM WEIGH-IN',
    source: 'DOC-154 (6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf, Library Intake/R01 - Boxing and Athlete Development)',
    source_read: 'pdftotext -layout from the PDF, sha256[:16] 0a644d4388988c95; the title\'s two PDF lines joined',
    counts: { text: 2, subheading: 4, checkbox: 15, bullet: 3 },
  },
];
export const SECTIONS = SHEETS.map((sheet) => sheet.section);
const STORAGE = 'verbatim text on the record (Jason 2026-11-09 (D-OQ195); OD-2026-11-29-002 PL2 J1 A)';
const SOURCE_TEXT = `${SOURCE_FILE} (sha256[:16] ${SOURCE_SHA256.slice(0, 16)})`;
/** Added to field_labels.groups.sources; the status stays OBSERVED. */
export const GROUP_LABEL_SOURCES = [
  ...SHEETS.map((sheet) => sheet.source),
  'Jason 2026-11-16 (OD-2026-11-16-002)',
  `${RULING} (PL2 J1 A, O1 A, O3 A)`,
  SOURCE_TEXT,
];

// RULING 2'S NOTES (OD-2026-11-16-004 ruling 2; OD-2026-11-29-002 PL2 O2 A, J3 A). Beside the "excess salt",
// "slightly lower carbs" / "Slightly reduce carbs", "No extreme weight cutting" and Day -1 "REST / WEIGH-IN"
// lines of sheets 3 and 4, paired as the ruling text says: the salt line takes the "Sodium matters" line and
// the minors line; the carb line and "No extreme weight cutting" the minors line; Day -1 the USA Boxing line
// as ruling 1 words it. 5 per sheet, 10 in all, after lane YR's two in details.beside_lines. Each sheet line
// must be found exactly once, word for word; nothing on a sheet is edited.
export const DEFAULTS_FILE = 'pathway-catalog/seed_pathway_stage_defaults.csv';
export const NOTE_RULING = 'OD-2026-11-16-004';
/** The "Sodium matters" hydration line, word for word as the Y2 hydration default holds it (Long Road, LR-157). */
export const SODIUM = {
  line_key: 'hydration_monitoring_and_replacement',
  line_text: 'Sodium matters. Boxers train hot, in long sleeves, and sweat heavily. Plain water in large volumes without sodium can cause problems',
  sources: ['LR-157'],
  // The default row's own status (REPORTED; its evidence: UNTIERED, Long Road practice).
  status: 'REPORTED',
};
/** The minors line: PPBF's own words, AI-drafted and labelled (J3 A); no ACSM sentence (OD-2026-10-02-013 2A). */
// Drafted in the PL2 finding (2026-11-28, section 2, J3 option A, "INFERRED paraphrase, for review"); adopted unchanged.
export const MINORS_DRAFT = 'AI draft (PL2 finding 2026-11-28, J3 A example; adopted by lane PL2, 2026-11-30; OD-2026-11-29-002 PL2 J3 A)';
export const MINORS = {
  line_key: 'youth_weight_making_information',
  line_text: 'For under-18s, the ACSM 2021 consensus discourages any weight making (all weight-category sports, partly boxing).',
  sources: ['EXT-ACSM-2021 Table 6'],
  caveat: `${MINORS_DRAFT}: in PPBF's own words, not the ACSM text. The evidence is from all weight-category sports, partly boxing (youth default youth_weight_making_information; D-PK47).`,
  draft: MINORS_DRAFT,
  status: 'INFERRED',
};
/** The USA Boxing day-of weigh-in line, as lane YR placed it beside sheets 1 and 2 (ruling 1). */
export const USAB = { line_key: BESIDE_LINE.line_key, line_text: BESIDE_LINE.line_text, sources: BESIDE_LINE.sources, caveat: BESIDE_LINE.caveat };
/** Which sheet line takes which notes, by the ruling's own words for the line. */
export const PAIRINGS = [
  { line: 'the "excess salt" line', match: (text) => text.includes('excess salt'), notes: [SODIUM, MINORS] },
  { line: 'the "slightly lower carbs" / "Slightly reduce carbs" line', match: (text) => /slightly lower carbs|Slightly reduce carbs/.test(text), notes: [MINORS] },
  { line: '"No extreme weight cutting"', match: (text) => text === 'No extreme weight cutting', notes: [MINORS] },
  { line: 'the Day -1 "REST / WEIGH-IN" line', match: (text) => text.startsWith('DAY -1 REST / WEIGH-IN'), notes: [USAB] },
];
/** The beside_lines label says it is in part an AI draft; each note carries its own status where it has one. */
export const NOTE_LABEL_DRAFT = 'in part: the youth_weight_making_information lines on DOC-154 sheets 3 and 4 are an AI draft, status INFERRED (OD-2026-11-29-002 PL2 J3 A)';
/** Added to field_labels.beside_lines.sources. */
export const NOTE_LABEL_SOURCES = [
  'Jason 2026-11-16 (OD-2026-11-16-004 ruling 2)',
  `${RULING} (PL2 O2 A, J3 A)`,
  `${DEFAULTS_FILE} hydration_monitoring_and_replacement (LR-157)`,
];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const CHECKBOX = '[ ] ';
const BULLET = '• ';

/** The fenced text of one sheet's section of the source-text file, one entry per line. */
export function sheetLines(sourceText, heading) {
  const start = sourceText.indexOf(`\n${heading}\n`);
  if (start < 0) throw new ExportError(`${SOURCE_FILE} has no section "${heading}"`);
  const fence = sourceText.indexOf('```text\n', start);
  const end = sourceText.indexOf('\n```', fence + 8);
  if (fence < 0 || end < 0) throw new ExportError(`${SOURCE_FILE} section "${heading}" has no text block`);
  return sourceText.slice(fence + 8, end).split('\n');
}

/** One source line as a block, or a stop. */
export function blockOf(line, where) {
  if (line !== line.trim() || line === '') throw new ExportError(`${where}: a blank line or one with outer spaces: ${JSON.stringify(line)}`);
  if (line.startsWith(CHECKBOX)) return { text: line.slice(CHECKBOX.length), type: 'checkbox' };
  if (line.startsWith(BULLET)) return { text: line.slice(BULLET.length), type: 'bullet' };
  if (/_{3,}/.test(line)) return { text: line, type: 'text' };
  if (line === line.toUpperCase() && /[A-Z]/.test(line)) return { text: line, type: 'subheading' };
  throw new ExportError(`${where}: a line this load does not know how to keep: ${JSON.stringify(line)}`);
}

/** A block back as its source line: the inverse of blockOf. */
export function sourceLineOf(block) {
  return block.type === 'checkbox' ? `${CHECKBOX}${block.text}` : block.type === 'bullet' ? `${BULLET}${block.text}` : block.text;
}

/** Sheets 3 and 4 as DOC-154 groups, read from the source-text file (`expectedSha` is for tests only). */
export function buildGroups(sourceText, expectedSha = SOURCE_SHA256) {
  if (sha256(sourceText) !== expectedSha) {
    throw new ExportError(`${SOURCE_FILE} has changed: sha256 ${sha256(sourceText)}, expected ${expectedSha}. Nothing is written.`);
  }
  return SHEETS.map((sheet) => {
    const [title, ...rest] = sheetLines(sourceText, sheet.heading);
    const blocks = rest.map((line, index) => blockOf(line, `${sheet.section} line ${index + 2}`));
    const counts = Object.fromEntries(Object.keys(sheet.counts).map((type) => [type, blocks.filter((block) => block.type === type).length]));
    if (sortedJson(counts) !== sortedJson(sheet.counts) || blocks.length !== Object.values(sheet.counts).reduce((a, b) => a + b, 0)) {
      throw new ExportError(`${sheet.section}: block counts ${sortedJson(counts)} (${blocks.length}), expected ${sortedJson(sheet.counts)}`);
    }
    return {
      blocks,
      drill_refs: [],
      heading: title,
      order: sheet.order,
      section: sheet.section,
      source: sheet.source,
      source_read: sheet.source_read,
      source_text: SOURCE_TEXT,
      storage: STORAGE,
    };
  });
}

/** Ruling 2's 10 notes for sheets 3 and 4, each at its sheet line; the Sodium line is checked against the defaults file. */
export function buildNotes(groups, defaultsText) {
  const defaults = readCsv(defaultsText);
  const at = (name) => defaults.header.indexOf(name);
  if (['default_key', 'scope', 'display_text'].some((name) => at(name) < 0)) throw new ExportError(`${DEFAULTS_FILE} lacks default_key, scope or display_text`);
  const hydration = defaults.rows.filter((cells) => cells[at('default_key')] === SODIUM.line_key && cells[at('scope')] === 'Y2');
  if (hydration.length !== 1 || !hydration[0][at('display_text')].includes(SODIUM.line_text)) {
    throw new ExportError(`the "Sodium matters" line is not word for word in the Y2 ${SODIUM.line_key} default of ${DEFAULTS_FILE}`);
  }
  // In each sheet, in line order; under one line, in the pairing's order (salt: Sodium, then minors).
  return groups.flatMap((group) => PAIRINGS.flatMap((pairing) => {
    const places = group.blocks.map((block, index) => (pairing.match(block.text) ? index : -1)).filter((index) => index >= 0);
    if (places.length !== 1) throw new ExportError(`${group.section}: ${pairing.line} is found ${places.length} times, not once`);
    return pairing.notes.map((note) => ({ ...note, block_index: places[0], group_section: group.section, ruling: NOTE_RULING, sheet_text: group.blocks[places[0]].text }));
  }).sort((x, y) => x.block_index - y.block_index));
}

const rowLine = (header, row) => writeCsv(header, [header.map((name) => row[name] ?? '')]).split('\n')[1] + '\n';

/** The committed row with this lane's additions taken out: lane YR's row. */
export function withoutSheets(row) {
  const details = JSON.parse(row.details);
  const labels = JSON.parse(row.field_labels);
  details.groups = details.groups.filter((group) => !SECTIONS.includes(group.section));
  details.beside_lines = details.beside_lines.filter((line) => !SECTIONS.includes(line.group_section));
  labels.groups.sources = labels.groups.sources.filter((source) => !GROUP_LABEL_SOURCES.includes(source));
  if (!labels.beside_lines || !Array.isArray(labels.beside_lines.sources)) throw new ExportError('the DOC-154 row has no field_labels.beside_lines sources');
  labels.beside_lines.sources = labels.beside_lines.sources.filter((source) => !NOTE_LABEL_SOURCES.includes(source));
  if (labels.beside_lines.draft === NOTE_LABEL_DRAFT) delete labels.beside_lines.draft;
  return { ...row, details: sortedJson(details), field_labels: sortedJson(labels) };
}

/** The row with sheets 3 and 4 after sheets 1 and 2, their notes after lane YR's two, and their sources on the labels. */
export function withSheets(row, groups, notes) {
  const details = JSON.parse(row.details);
  const labels = JSON.parse(row.field_labels);
  details.groups = [...details.groups, ...groups];
  details.beside_lines = [...details.beside_lines, ...notes];
  labels.groups.sources = [...labels.groups.sources, ...GROUP_LABEL_SOURCES];
  labels.beside_lines.sources = [...labels.beside_lines.sources, ...NOTE_LABEL_SOURCES];
  labels.beside_lines.draft = NOTE_LABEL_DRAFT;
  return { ...row, details: sortedJson(details), field_labels: sortedJson(labels) };
}

/** The tracks file as this load writes it, from the committed file and the source text. */
export function loadSheets(tracksText, sourceText, expectedSha = SOURCE_SHA256, defaultsText = readText(path.join(REPO_ROOT, 'apps/web/seed-data', DEFAULTS_FILE))) {
  const table = readCsv(tracksText);
  const rows = table.rows.map((cells) => Object.fromEntries(table.header.map((name, index) => [name, cells[index] ?? ''])));
  if (writeCsv(table.header, table.rows) !== tracksText) throw new ExportError(`${TRACKS_FILE} does not read back byte for byte; nothing is written`);
  const at = rows.findIndex((row) => row.track_id === DOC154_TRACK_ID);
  if (at < 0 || rows.filter((row) => row.track_id === DOC154_TRACK_ID).length !== 1) throw new ExportError(`${TRACKS_FILE} must hold the DOC-154 track ${DOC154_TRACK_ID} once`);
  const base = withoutSheets(rows[at]);
  if (sha256(rowLine(table.header, base)) !== V1_ROW_SHA256) {
    throw new ExportError(`the DOC-154 row without sheets 3 and 4 is not lane YR's row (sha256 ${sha256(rowLine(table.header, base))}, expected ${V1_ROW_SHA256}); nothing is written`);
  }
  const groups = buildGroups(sourceText, expectedSha);
  const next = withSheets(base, groups, buildNotes(groups, defaultsText));
  return writeCsv(table.header, rows.map((row, index) => table.header.map((name) => (index === at ? next : row)[name] ?? '')));
}

/** A file as text with LF line ends (a Windows checkout may hold CRLF); a missing file stops the load. */
function readText(file) {
  if (!fs.existsSync(file)) throw new ExportError(`${file} not found; nothing is written`);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

export function main(argv) {
  const known = new Set(['--check', '--seed']);
  const seedAt = argv.indexOf('--seed');
  const seedValue = seedAt >= 0 ? argv[seedAt + 1] : undefined;
  if (seedAt >= 0 && (!seedValue || seedValue.startsWith('--'))) throw new ExportError('--seed needs a seed-data folder');
  const unknown = argv.filter((arg, index) => !known.has(arg) && !(seedAt >= 0 && index === seedAt + 1));
  if (unknown.length > 0) throw new ExportError(`unknown argument(s): ${unknown.join(' ')}`);
  const check = argv.includes('--check');
  const seedDir = seedAt >= 0 ? path.resolve(seedValue) : path.join(REPO_ROOT, 'apps/web/seed-data');
  const tracksPath = path.join(seedDir, TRACKS_FILE);
  const current = readText(tracksPath);
  const next = loadSheets(current, readText(path.join(REPO_ROOT, SOURCE_FILE)), SOURCE_SHA256, readText(path.join(seedDir, DEFAULTS_FILE)));
  if (check) {
    if (next !== current) {
      process.stderr.write(`${TRACKS_FILE} is not what the DOC-154 sheets 3-4 load writes; run it without --check\n`);
      return 1;
    }
    process.stdout.write(`${TRACKS_FILE}: DOC-154 sheets 3 and 4 as loaded; nothing written\n`);
    return 0;
  }
  if (next !== current) fs.writeFileSync(tracksPath, next);
  process.stdout.write(`${TRACKS_FILE}: DOC-154 sheets 3 and 4 ${next === current ? 'already loaded; nothing written' : 'written'}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    process.stderr.write(`stopped: ${error.message}\n`);
    process.exitCode = 2;
  }
}
